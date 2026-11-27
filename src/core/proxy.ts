import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { assertBudget } from './costs.js';
import type { PendingOp } from './db.js';
import { generatedDirections, toProviderDirection } from './directions.js';
import type { ProviderName } from './env.js';
import { DEFAULT_STAND_ANIMATION, fitForAsset, mergeResults, runOp, saveSource, type OpResult } from './pipeline.js';
import type { Project } from './project.js';
import { readFrameRef } from './references.js';
import type { AssetRecord, ProxyModel } from './schema.js';
import type { JobState, Provider } from '../providers/provider.js';
import type { Providers } from '../providers/registry.js';
import {
  LUDO_MODEL_CREDITS,
  LUDO_READY_IMAGE_CREDITS,
  LUDO_STILL_CREDITS,
  LudoClient,
  turnDirection,
  type LudoStillsRequest,
  type LudoViewPerspective,
} from '../providers/ludo.js';
import { alphaBBox, decode, imageSize } from '../image/raw.js';
import { contactSheet } from '../image/sheet.js';

/**
 * 2D → 3D proxy rotation on Ludo's Directional Sprites: an image becomes a GLB,
 * which is rendered from every direction on one floor and scale.
 *
 * The chain is up to three paid steps, each its own runOp: redraw the image as a
 * 3D render (optional), build the GLB, render the stills. Each step's result is
 * kept (sources/, asset.proxy), so a timeout or a budget stop never pays twice:
 * job_wait collects a running step, and calling generate_rotation again carries
 * on from what is there. Only that call starts the next paid step; job_wait
 * doesn't spend anything by itself.
 */

/** Below this, a still is too small to model from: use the provider's original */
const GOOD_SOURCE_SIZE = 512;
const SMALL_SOURCE_SIZE = 256;
/** The closest colours to the character's own (seen live, 1 Nov 2026): the other styles repaint it */
const DEFAULT_STYLE = 'plain_3d';
/** The front must beat the next view by this much, or the sheet needs checking */
const CLEAR_MARGIN = 1.05;

export type ProxyOptions = {
  assetId: string;
  from?: string;
  animation?: string;
  directions?: string[];
  provider?: ProviderName;
  timeoutSec?: number;
  /** the front view to model: a frame reference or a path (default: the original behind the still) */
  image?: string;
  /** the same subject from behind: a frame reference or a path. prop only */
  backImage?: string;
  /** prop 4 credits, hero 15 */
  model?: 'prop' | 'hero';
  /** redraw the image as a 3D render first (0.5 credits). It came back in an A-pose, so it's off by default */
  redraw?: boolean;
  /** a style id from Directional Sprites */
  style?: string;
  styleParams?: Record<string, unknown>;
  perspective?: LudoViewPerspective;
  /** build a new model even when one exists for this image */
  rebuild?: boolean;
};

export const sha256 = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');
const asPng = (buf: Buffer) => sharp(buf).png().toBuffer();

/** Phase 21: the upscale (upscale_image) of exactly these bytes, if one was made, kept in its sources/ */
export function upscaledOf(project: Project, asset: AssetRecord, still: Buffer): Buffer | undefined {
  const hash = sha256(still);
  for (const row of project.db().jobs({ assetId: asset.id, status: 'done' })) {
    if (row.op.kind !== 'upscale' || row.op.upscaleOf !== hash) continue;
    const file = path.join(project.sourcesDir(asset.id, row.id), 'upscaled.png');
    if (fs.existsSync(file)) return fs.readFileSync(file);
  }
  return undefined;
}

/** The provider's image behind a raw still: the one that fits to exactly those pixels */
async function originalOf(project: Project, asset: AssetRecord, still: Buffer): Promise<Buffer | undefined> {
  for (const row of project.db().jobs({ assetId: asset.id, status: 'done' })) {
    if (row.op.kind !== 'image' && row.op.kind !== 'edit' && row.op.kind !== 'remove-background' && row.op.kind !== 'rotation') continue;
    const dir = project.sourcesDir(asset.id, row.id);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.png'))) {
      const original = fs.readFileSync(path.join(dir, name));
      if ((await fitForAsset(project, asset, original)).equals(still)) return original;
    }
  }
  return undefined;
}

/**
 * What to send a model that works from a picture, as a PNG: the still when it's
 * large enough, else the larger image it came from. A canvas-sized still throws
 * away the detail the model needs (QA: Ludo's rotations from a 64×64 still came
 * back pixelated; from the 768 px original they're as crisp as it).
 */
export async function largestSource(project: Project, asset: AssetRecord, still: Buffer, warnings: string[], advice: string): Promise<Buffer> {
  const size = await imageSize(still);
  if (Math.max(size.width, size.height) >= GOOD_SOURCE_SIZE) return asPng(still);
  const original = await originalOf(project, asset, still);
  if (original) return asPng(original);
  const upscaled = upscaledOf(project, asset, still);
  if (upscaled) return asPng(upscaled);
  if (Math.max(size.width, size.height) < SMALL_SOURCE_SIZE) {
    warnings.push(`Working from a ${size.width}×${size.height} still, which is small for this. ${advice} (upscale_image makes a larger one for 0.5 credits.)`);
  }
  return asPng(still);
}

const PROXY_SOURCE_ADVICE = 'Pass proxy.image for a larger picture of the character.';

/** Camera height for the game's projection */
export function perspectiveFor(project: Project): LudoViewPerspective {
  const projection = project.styleGuide().projection;
  return projection === 'side' ? 'horizon' : projection === 'top-down' ? 'high' : 'low';
}

/** Colours of a figure on a small grid, each channel relative to its own mean: a render is brighter than a painting */
async function signature(png: Buffer): Promise<{ cells: number[] } | undefined> {
  const box = alphaBBox(await decode(png));
  if (!box) return undefined;
  const crop = { left: box.left, top: box.top, width: box.right - box.left + 1, height: box.bottom - box.top + 1 };
  const data = await sharp(png).extract(crop).resize(12, 16, { fit: 'fill' }).flatten({ background: '#808080' }).removeAlpha().raw().toBuffer();
  const means = [0, 1, 2].map(c => data.filter((_, i) => i % 3 === c).reduce((t, v) => t + v, 0) / (data.length / 3));
  return { cells: [...data].map((v, i) => v - means[i % 3]) };
}

const difference = (a: { cells: number[] }, b: { cells: number[] }) => a.cells.reduce((t, v, i) => t + Math.abs(v - b.cells[i]), 0) / a.cells.length;

/**
 * Which way a model really faces, in degrees clockwise from the front Ludo
 * assumes. Seen live: three prop models faced S, and a hero model of the same
 * picture came back turned, its front in the W view. The previews are free.
 */
export async function measureYaw(client: LudoClient, model: LudoStillsRequest['model'], source: Buffer, warnings: string[]): Promise<number> {
  const unknown = (why: string) => {
    warnings.push(`Couldn't check which way the model faces (${why}), so it's taken to face the viewer. Check the sheet.`);
    return 0;
  };
  let views: Awaited<ReturnType<LudoClient['directionalPreview']>>;
  try {
    views = await client.directionalPreview({ model, directions: ['south', 'west', 'north', 'east'], styleId: DEFAULT_STYLE, perspective: 'low', size: 192 });
  } catch (e) {
    return unknown(e instanceof Error ? e.message.slice(0, 120) : String(e));
  }
  const front = await signature(source);
  if (!front || !views.length) return unknown('no previews came back');
  const scored: { yaw: number; score: number }[] = [];
  for (const [yaw, direction] of [[0, 'south'], [90, 'west'], [180, 'north'], [270, 'east']] as const) {
    const url = views.find(v => v.direction === direction)?.urls[0];
    const view = url ? await signature(await client.download(url)) : undefined;
    if (view) scored.push({ yaw, score: difference(front, view) });
  }
  if (!scored.length) return unknown('the previews were empty');
  scored.sort((a, b) => a.score - b.score);
  if (scored.length > 1 && scored[1].score / scored[0].score < CLEAR_MARGIN) {
    warnings.push(`The model's front and ${scored[1].yaw - scored[0].yaw === 180 || scored[0].yaw - scored[1].yaw === 180 ? 'back' : 'side'} look alike, so which way it faces is a best guess. Check that the sheet's directions are right.`);
  }
  return scored[0].yaw;
}

type Resolved = {
  asset: AssetRecord;
  client: LudoClient;
  animation: string;
  from: string;
  /** the image as given, whose hash says whether a model is still current */
  input: Buffer;
  warnings: string[];
};

function resolve(project: Project, providers: Providers, opts: ProxyOptions): Resolved {
  const asset = project.asset(opts.assetId);
  const client = providers.choose(project, 'proxy', opts.provider);
  if (!(client instanceof LudoClient)) throw new Error('method "proxy" needs Ludo');
  const animation = opts.animation ?? DEFAULT_STAND_ANIMATION;
  const from = opts.from ?? (asset.directions.includes('s') ? 's' : asset.directions[0]);
  if (!opts.image && toProviderDirection(from) !== 'south') {
    throw new Error(`A 3D model is built from a front view, and "${from}" isn't one. Pass proxy.image with a picture of the character facing the viewer.`);
  }
  const stillFile = project.listFrameFiles(asset.id, 'raw', animation, from)[0];
  if (!stillFile && !opts.image) throw new Error(`No raw/${animation}/${from} image to model. Generate or import it first.`);
  const input = opts.image ? readFrameRef(project, asset, opts.image) : fs.readFileSync(stillFile);
  return { asset, client, animation, from, input, warnings: [] };
}

/** The GLB to send: its URL while that works, which is lighter than the file. URLs may expire; the file doesn't */
async function modelRef(project: Project, client: LudoClient, glb: NonNullable<ProxyModel['model']>): Promise<string | Buffer> {
  if (glb.url && (await client.isReachable(glb.url))) return glb.url;
  return fs.readFileSync(path.resolve(project.root, glb.file));
}

export async function proxyRotation(project: Project, providers: Providers, opts: ProxyOptions): Promise<OpResult> {
  const { asset, client, animation, from, input, warnings } = resolve(project, providers, opts);
  const defaults = project.styleGuide().providerStyle.ludo.proxy;

  // the source is drawn already, so it's rendered only when asked for by name
  const asked = opts.directions ?? asset.directions;
  const wanted = generatedDirections(asked, asset.mirror).filter(d => asset.directions.includes(d) && (d !== from || opts.directions?.includes(from)));
  if (!wanted.length) throw new Error('Nothing to rotate: every other direction is mirrored or not on the asset.');
  const providerDirs = wanted.map(d => {
    const p = toProviderDirection(d);
    if (!p) throw new Error(`Direction "${d}" has no compass equivalent for rotation`);
    return p;
  });

  const busy = project.pending(asset.id).filter(op => op.kind === 'proxy');
  if (busy.length) throw new Error(`A proxy step is still running (${busy.map(op => op.id).join(', ')}). Call job_wait, then generate_rotation again.`);

  const style = opts.style ?? defaults?.style ?? DEFAULT_STYLE;
  // free, and it catches a mistyped style before anything is paid for
  if (opts.style) {
    const styles = await client.directionalStyles();
    if (styles.length && !styles.some(s => s.id === style)) {
      throw new Error(`Unknown Directional Sprites style "${style}". Styles: ${styles.map(s => s.id).join(', ')}.`);
    }
  }

  const deadline = Date.now() + (opts.timeoutSec ?? 600) * 1000;
  const secondsLeft = () => Math.max(0, Math.round((deadline - Date.now()) / 1000));
  const results: OpResult[] = [];
  const stop = () => mergeResults(asset.id, [...results, { assetId: asset.id, done: [], pending: [], warnings }]);
  const waiting = () => {
    warnings.push('Call job_wait, then generate_rotation again with the same method: it carries on from this step, and nothing already paid for is paid again.');
    return stop();
  };

  const model = opts.model ?? defaults?.model ?? 'prop';
  const redraw = opts.redraw ?? false;
  if (model === 'hero' && opts.backImage) throw new Error('The hero generator takes the front image only. Use model "prop" with a back image.');
  const back = opts.backImage ? await asPng(readFrameRef(project, asset, opts.backImage)) : undefined;
  const backHash = back ? sha256(back) : undefined;

  const sourceHash = sha256(input);
  const usable = () => {
    const proxy = project.asset(asset.id).proxy;
    return proxy?.sourceHash === sourceHash ? proxy : undefined;
  };
  const hasModel = () => {
    const m = usable()?.model;
    return !!m && m.generator === model && m.redrawn === redraw && m.back === (back ? backHash : m.back);
  };
  if (opts.rebuild || !usable()) project.saveAsset({ ...project.asset(asset.id), proxy: undefined });

  // the whole chain's price, so one that can't finish doesn't start
  const needsRedraw = redraw && !usable()?.image;
  const stillsCredits = LUDO_STILL_CREDITS * providerDirs.length;
  assertBudget(project, client.name, {
    amount: (hasModel() ? 0 : LUDO_MODEL_CREDITS[model] + (needsRedraw ? LUDO_READY_IMAGE_CREDITS : 0)) + stillsCredits,
    unit: 'credits',
  }, asset.id);

  if (!hasModel()) {
    const source = opts.image ? await asPng(input) : await largestSource(project, asset, input, warnings, PROXY_SOURCE_ADVICE);
    if (needsRedraw) {
      const r = await runOp(project, providers, {
        asset,
        provider: client,
        op: 'proxy_image',
        kind: 'proxy',
        estimate: { amount: LUDO_READY_IMAGE_CREDITS, unit: 'credits' },
        timeoutSec: secondsLeft(),
        note: `${animation}/${from} redrawn as a 3D render`,
        affectsExport: false,
        extra: { proxy: { step: 'image', sourceHash, model, redrawn: true } },
        submit: () => client.readyImageFor3D(source),
      });
      results.push(r);
      if (r.pending.length) return waiting();
      if (!usable()?.image) return stop();
    }
    const ready = redraw ? usable()!.image! : undefined;
    const r = await runOp(project, providers, {
      asset,
      provider: client,
      op: 'proxy_model',
      kind: 'proxy',
      estimate: { amount: LUDO_MODEL_CREDITS[model], unit: 'credits' },
      timeoutSec: secondsLeft(),
      note: `${model} model of ${animation}/${from}`,
      affectsExport: false,
      extra: { proxy: { step: 'model', sourceHash, model, redrawn: redraw, back: backHash } },
      submit: () =>
        client.create3DModel({
          image: ready?.url ?? (ready ? fs.readFileSync(path.resolve(project.root, ready.file)) : source),
          backImage: back,
          model,
        }),
    });
    results.push(r);
    if (r.pending.length) return waiting();
    if (!hasModel()) return stop();
  }

  const glb = usable()!.model!;
  const ref = await modelRef(project, client, glb);
  const front = async () => (opts.image ? asPng(input) : largestSource(project, asset, input, warnings, PROXY_SOURCE_ADVICE));
  const yaw = glb.yaw ?? (await measureYaw(client, ref, await front(), warnings));
  if (glb.yaw === undefined) project.updateAsset(asset.id, { proxy: { model: { yaw } } });
  if (yaw) warnings.push(`The ${glb.generator} model came back turned ${yaw}° from facing the viewer; the directions are corrected for that.`);
  const views = providerDirs.map(d => turnDirection(d, yaw));

  const r = await runOp(project, providers, {
    asset,
    provider: client,
    op: 'generate_rotation',
    kind: 'rotation',
    target: { stage: 'raw', animation, direction: from },
    estimate: { amount: stillsCredits, unit: 'credits' },
    timeoutSec: secondsLeft(),
    note: `${animation}: ${from} → ${wanted.join(', ')} (${glb.generator} model, style ${style})`,
    extra: {
      proxy: { step: 'stills', sourceHash, model: glb.generator, redrawn: glb.redrawn, turned: Object.fromEntries(views.map((v, i) => [v, providerDirs[i]])) },
    },
    submit: async () => {
      const sub = await client.directionalStills({
        model: ref,
        directions: views,
        styleId: style,
        styleParams: opts.styleParams ?? defaults?.styleParams,
        perspective: opts.perspective ?? defaults?.perspective ?? perspectiveFor(project),
      });
      return { ...sub, body: { ...(sub.body as object), wanted } };
    },
  });
  results.push(r);
  return stop();
}

/** Free: how the asset's model looks from each direction in a style, without touching raw/ */
export async function proxyPreview(project: Project, providers: Providers, opts: ProxyOptions): Promise<{ sheet: Buffer; warnings: string[] }> {
  const { asset, client, from, input, warnings } = resolve(project, providers, opts);
  const proxy = asset.proxy;
  if (proxy?.sourceHash !== sha256(input) || !proxy.model) {
    throw new Error(`"${asset.id}" has no 3D model of this image yet. Previews are free but need one: run generate_rotation { method: 'proxy' } first.`);
  }
  const defaults = project.styleGuide().providerStyle.ludo.proxy;
  const style = opts.style ?? defaults?.style ?? DEFAULT_STYLE;
  const names = opts.directions ?? [from, ...generatedDirections(asset.directions, asset.mirror).filter(d => d !== from)];
  const dirs = names.map(d => toProviderDirection(d)).filter((d): d is string => !!d);
  const previews = await client.directionalPreview({
    model: await modelRef(project, client, proxy.model),
    directions: dirs.map(d => turnDirection(d, proxy.model!.yaw ?? 0)),
    styleId: style,
    styleParams: opts.styleParams ?? defaults?.styleParams,
    perspective: opts.perspective ?? defaults?.perspective ?? perspectiveFor(project),
    size: dirs.length > 2 ? 256 : 384,
  });
  if (!previews.length) throw new Error('Ludo returned no preview (a newer preview cancels an older one). Try again.');
  const frames: Buffer[] = [];
  for (const p of previews) if (p.urls[0]) frames.push(await asPng(await client.download(p.urls[0])));
  const sheet = await contactSheet([{ label: style, note: 'free preview', frames, captions: names }], { smooth: true, title: `${asset.id}: ${style}` });
  return { sheet, warnings };
}

/** A finished step of the chain: keep what came back in sources/ and note it on the asset */
export async function importProxyStep(project: Project, provider: Provider, assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  if (!(provider instanceof LudoClient) || !op.proxy) return [`${op.id}: not a proxy step`];
  const { step, sourceHash, model, redrawn, back } = op.proxy;
  const payload = provider.jobPayload(jobs[0]) as Record<string, unknown> | undefined;
  const rel = (name: string) => project.rel(path.join(project.sourcesDir(assetId, op.id), name));

  if (step === 'image') {
    const url = typeof payload?.url === 'string' ? payload.url : undefined;
    if (!url) return [`${op.id}: Ludo returned no image`];
    saveSource(project, assetId, op.id, 'ready.png', await provider.download(url));
    project.updateAsset(assetId, { proxy: { sourceHash, image: { file: rel('ready.png'), url } } });
    return [];
  }

  const url = typeof payload?.model_url === 'string' ? payload.model_url : undefined;
  if (!url) return [`${op.id}: Ludo returned no model`];
  saveSource(project, assetId, op.id, 'model.glb', await provider.download(url));
  const snapshots = Array.isArray(payload?.snapshots) ? payload.snapshots : [];
  for (const [i, shot] of snapshots.entries()) {
    if (typeof shot === 'string') saveSource(project, assetId, op.id, `snapshot-${String(i + 1).padStart(2, '0')}.png`, await provider.download(shot));
  }
  const asset = project.asset(assetId);
  const image = asset.proxy?.sourceHash === sourceHash ? asset.proxy.image : undefined;
  project.saveAsset({ ...asset, proxy: { sourceHash, image, model: { file: rel('model.glb'), url, generator: model, redrawn, back } } });
  return [];
}
