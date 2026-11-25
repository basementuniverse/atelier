import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { Project } from './project.js';
import type { AssetRecord, ModelRecord } from './schema.js';
import { archiveModel, fittedFrame, modelOf, modelSheet, modelsDir, requireModel } from './models.js';
import { cameraFor, loadModel, modelPath } from './render.js';
import { frontMatrix, render } from '../../web/render/raster.js';
import { contactSheet } from '../image/sheet.js';

/**
 * Small model tools from the QA round (22 Nov 2026): recolouring part of a
 * model's texture (a Ludo hero model invented brown hair on a bald
 * character's head), and one model and rig shared between assets (two bodies
 * needed the mannequin's, copied by hand).
 */

// -----------------------------------------------------------------------------
// GLB: the JSON and binary chunks, and one image swapped
// -----------------------------------------------------------------------------

type Gltf = {
  materials?: { pbrMetallicRoughness?: { baseColorTexture?: { index: number } } }[];
  textures?: { source?: number; extensions?: Record<string, { source?: number }> }[];
  images?: { bufferView?: number; mimeType?: string; uri?: string }[];
  bufferViews: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
  buffers: { byteLength: number; uri?: string }[];
};

export function readGlb(buf: Buffer): { json: Gltf; bin: Buffer } {
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('Not a GLB file');
  let at = 12;
  let json: Gltf | undefined;
  let bin = Buffer.alloc(0);
  while (at + 8 <= buf.length) {
    const len = buf.readUInt32LE(at);
    const type = buf.readUInt32LE(at + 4);
    const chunk = buf.subarray(at + 8, at + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(chunk.toString('utf8'));
    else if (type === 0x004e4942) bin = Buffer.from(chunk);
    at += 8 + len;
  }
  if (!json) throw new Error('GLB has no JSON chunk');
  return { json, bin };
}

/** A GLB with one buffer view's bytes replaced, every view repacked 4-byte aligned */
export function replaceView(json: Gltf, bin: Buffer, view: number, bytes: Buffer): Buffer {
  const parts: Buffer[] = [];
  let offset = 0;
  const views = json.bufferViews.map((v, i) => {
    const data = i === view ? bytes : bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
    const out = { ...v, byteOffset: offset, byteLength: data.length };
    parts.push(data);
    const pad = (4 - (data.length % 4)) % 4;
    if (pad) parts.push(Buffer.alloc(pad));
    offset += data.length + pad;
    return out;
  });
  const newBin = Buffer.concat(parts);
  const next = { ...json, bufferViews: views, buffers: [{ ...json.buffers[0], byteLength: newBin.length }, ...json.buffers.slice(1)] };
  let js = Buffer.from(JSON.stringify(next), 'utf8');
  if (js.length % 4) js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + js.length + 8 + newBin.length, 8);
  const chunk = (len: number, type: number) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(len, 0);
    b.writeUInt32LE(type, 4);
    return b;
  };
  return Buffer.concat([header, chunk(js.length, 0x4e4f534a), js, chunk(newBin.length, 0x004e4942), newBin]);
}

/** The buffer views of the base-colour images the materials use */
function baseColourViews(json: Gltf): number[] {
  const out = new Set<number>();
  for (const m of json.materials ?? []) {
    const t = m.pbrMetallicRoughness?.baseColorTexture?.index;
    if (t === undefined) continue;
    const tex = json.textures?.[t];
    const source = tex?.source ?? Object.values(tex?.extensions ?? {}).find(e => e.source !== undefined)?.source;
    const view = source !== undefined ? json.images?.[source]?.bufferView : undefined;
    if (view !== undefined) out.add(view);
  }
  return [...out];
}

// -----------------------------------------------------------------------------
// model_texture_edit
// -----------------------------------------------------------------------------

/** Hue in degrees (a range may wrap past 360, e.g. [340, 20]), saturation and value 0–1 */
export type ColourRange = { hue?: [number, number]; saturation?: [number, number]; value?: [number, number] };

export type TextureEditOptions = {
  assetId: string;
  /** the texels to recolour, by colour (with `paint`, only those painted too) */
  select?: ColourRange;
  /**
   * the texels to recolour, painted on a render (the Model page, Phase 14):
   * texture coordinates, u, v, u, v …, each grown by `radius` texels
   */
  paint?: { uvs: number[]; radius?: number };
  /** the colour they become (#rrggbb), shaded as they were; or `sample`, the median of another range (e.g. the skin) */
  to?: string;
  sample?: ColourRange;
  /** or the median of the texels at these texture coordinates (u, v …): a colour picked on the model */
  sampleAt?: number[];
  /** or the fitted still's own colours, laid on the texture through the fit (the texels it shows; the rest are kept) */
  fromStill?: boolean;
  /** px the selection grows by before it's feathered (default 2) */
  grow?: number;
  /** look only: report and preview, write nothing */
  dryRun?: boolean;
};

function hsv(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max ? d / max : 0, max];
}

function inRange(h: number, s: number, v: number, r: ColourRange): boolean {
  if (r.hue) {
    const [a, b] = r.hue;
    if (a <= b ? h < a || h > b : h < a && h > b) return false;
  }
  if (r.saturation && (s < r.saturation[0] || s > r.saturation[1])) return false;
  if (r.value && (v < r.value[0] || v > r.value[1])) return false;
  return true;
}

const parseHex = (hex: string): [number, number, number] => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`"${hex}" isn't a #rrggbb colour`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** One texture recoloured: the selection grown and feathered, the new colour shaded by each texel's value against the selection's median */
/** Texels at texture coordinates (u, v …), each grown to a disc of `radius` texels */
function texelMask(uvs: number[], width: number, height: number, radius = 0): Uint8Array {
  const out = new Uint8Array(width * height);
  const r = Math.max(0, Math.round(radius));
  for (let i = 0; i + 1 < uvs.length; i += 2) {
    const u = uvs[i], v = uvs[i + 1];
    if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
    const cx = Math.floor((u - Math.floor(u)) * width);
    const cy = Math.floor((v - Math.floor(v)) * height);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const x = (((cx + dx) % width) + width) % width;
        const y = (((cy + dy) % height) + height) % height;
        out[y * width + x] = 1;
      }
    }
  }
  return out;
}

/** A still's colours on a texture: each still pixel's colour at the texel it shows (averaged), and which texels got one */
export type Projection = { uvs: Float32Array; colours: Uint8Array | Buffer; radius: number };

function projectedColours(p: Projection, width: number, height: number): { colour: Float32Array; has: Uint8Array } {
  const sum = new Float32Array(width * height * 4);
  const r = Math.max(0, Math.round(p.radius));
  for (let i = 0; i < p.uvs.length / 2; i++) {
    const u = p.uvs[i * 2], v = p.uvs[i * 2 + 1];
    if (!Number.isFinite(u) || p.colours[i * 4 + 3] < 128) continue;
    const cx = Math.floor((u - Math.floor(u)) * width);
    const cy = Math.floor((v - Math.floor(v)) * height);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const t = ((((cy + dy) % height) + height) % height) * width + ((((cx + dx) % width) + width) % width);
        // the pixel's own texel counts most
        const w = dx || dy ? 0.25 : 1;
        for (let c = 0; c < 3; c++) sum[t * 4 + c] += p.colours[i * 4 + c] * w;
        sum[t * 4 + 3] += w;
      }
    }
  }
  const has = new Uint8Array(width * height);
  for (let t = 0; t < width * height; t++) {
    if (!sum[t * 4 + 3]) continue;
    has[t] = 1;
    for (let c = 0; c < 3; c++) sum[t * 4 + c] /= sum[t * 4 + 3];
  }
  return { colour: sum, has };
}

async function recolour(bytes: Buffer, opts: TextureEditOptions, projection?: Projection): Promise<{ bytes: Buffer; before: Buffer; after: Buffer; share: number; colour: string }> {
  const img = sharp(bytes);
  const meta = await img.metadata();
  const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const n = info.width * info.height;
  const sel = Buffer.alloc(n);
  const values: number[] = [];
  const sampled: [number, number, number][] = [];
  const painted = opts.paint ? texelMask(opts.paint.uvs, info.width, info.height, opts.paint.radius ?? 1) : undefined;
  const picked = opts.sampleAt ? texelMask(opts.sampleAt, info.width, info.height, 1) : undefined;
  if (!opts.select && !painted) throw new Error('Choose the texels to change: a colour range (select) or a painted area (paint).');
  for (let i = 0; i < n; i++) {
    const [r, g, b] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
    const [h, s, v] = hsv(r / 255, g / 255, b / 255);
    if ((!opts.select || inRange(h, s, v, opts.select)) && (!painted || painted[i])) {
      sel[i] = 255;
      values.push(v);
    } else if (opts.sample && inRange(h, s, v, opts.sample)) sampled.push([r, g, b]);
    if (picked?.[i]) sampled.push([r, g, b]);
  }
  const share = values.length / n;
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
  let target: [number, number, number];
  const fromStill = projection ? projectedColours(projection, info.width, info.height) : undefined;
  if (opts.to) target = parseHex(opts.to);
  else if (opts.sample || opts.sampleAt) {
    if (!sampled.length) throw new Error(opts.sampleAt ? 'The picked colour fell off the texture: pick it on the model again.' : 'No texels match the sample range: widen it, or give a colour (to).');
    target = [0, 1, 2].map(c => median(sampled.map(p => p[c]))) as [number, number, number];
  } else if (fromStill) target = [0, 0, 0];
  else throw new Error('Give the colour the texels become (to: "#rrggbb"), a range or a point to sample it from (sample, sampleAt), or fromStill.');
  const vMid = median(values) || 1;
  const grow = opts.grow ?? 2;
  // grown, then feathered by as much again
  const soft = await sharp(sel, { raw: { width: info.width, height: info.height, channels: 1 } })
    .blur(Math.max(0.3, grow))
    .raw()
    .toBuffer();
  const out = Buffer.from(data);
  for (let i = 0; i < n; i++) {
    const w = Math.min(1, (soft[i] / 255) * 2);
    if (!w) continue;
    if (fromStill) {
      // the still's own colour where it shows this texel; texels it doesn't show keep theirs
      if (!fromStill.has[i]) continue;
      for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(data[i * 4 + c] * (1 - w) + fromStill.colour[i * 4 + c] * w);
      continue;
    }
    const [, , v] = hsv(data[i * 4] / 255, data[i * 4 + 1] / 255, data[i * 4 + 2] / 255);
    const shade = Math.max(0.8, Math.min(1.15, v / vMid));
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(data[i * 4 + c] * (1 - w) + Math.min(255, target[c] * shade) * w);
  }
  let encoded = sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } });
  encoded = meta.format === 'jpeg' ? encoded.removeAlpha().jpeg({ quality: 92 }) : meta.format === 'webp' ? encoded.webp({ quality: 92 }) : encoded.png();
  const preview = (raw: Buffer) => sharp(raw, { raw: { width: info.width, height: info.height, channels: 4 } }).resize(384, 384, { fit: 'inside' }).png().toBuffer();
  return { bytes: await encoded.toBuffer(), before: await preview(data), after: await preview(out), share, colour: fromStill ? 'from the still' : `#${target.map(c => c.toString(16).padStart(2, '0')).join('')}` };
}

/** Recolour the selected texels of one GLB's base-colour textures; the new GLB's bytes */
async function editGlb(file: string, opts: TextureEditOptions, projection?: Projection) {
  const views = baseColourViews(readGlb(fs.readFileSync(file)).json);
  if (!views.length) throw new Error(`${path.basename(file)} has no base-colour texture in the file to edit.`);
  let glb: Buffer = fs.readFileSync(file);
  let shown: Awaited<ReturnType<typeof recolour>> | undefined;
  for (const view of views) {
    const current = readGlb(glb);
    const v = current.json.bufferViews[view];
    const r = await recolour(current.bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength), opts, projection);
    glb = replaceView(current.json, current.bin, view, r.bytes);
    shown ??= r;
  }
  return { glb, shown: shown! };
}

export async function editModelTexture(project: Project, opts: TextureEditOptions): Promise<{ record: ModelRecord; notes: string[]; sheet: Buffer }> {
  const asset = project.asset(opts.assetId);
  const record = requireModel(project, asset);
  const dir = project.assetDir(asset.id);
  const files = [record.file, ...(record.rig ? [record.rig.file] : [])];
  const notes: string[] = [];
  const rows = [];
  const next = structuredClone(record);
  const projection = opts.fromStill ? await stillProjection(project, asset, record) : undefined;
  for (const rel of files) {
    const { glb, shown } = await editGlb(path.resolve(dir, rel), opts, projection);
    notes.push(`${rel}: ${Math.round(shown.share * 1000) / 10}% of the texture selected, recoloured ${shown.colour}`);
    rows.push({ label: path.basename(rel), note: `${Math.round(shown.share * 1000) / 10}% → ${shown.colour}`, frames: [shown.before, shown.after], captions: ['before', 'after'] });
    if (opts.dryRun) continue;
    // a new file: the old one stays, for the model history
    const hash = crypto.createHash('sha256').update(glb).digest('hex').slice(0, 8);
    const out = `models/${path.basename(rel, '.glb').replace(/-tex-[0-9a-f]{8}$/, '')}-tex-${hash}.glb`;
    fs.writeFileSync(path.join(dir, out), glb);
    if (rel === record.file) next.file = out;
    else next.rig!.file = out;
  }
  if (!opts.dryRun) {
    project.replaceAsset(
      asset.id,
      a => {
        a.modelHistory = archiveModel(a, record);
        a.model = next;
      },
      'model_texture_edit'
    );
    notes.push(`The model${record.rig ? ' and its rig' : ''} now use the recoloured texture; asset_revert on the model's generation puts the old one back.`);
  } else notes.push('Dry run: nothing was written.');
  const textures = await contactSheet(rows, { smooth: true, title: `${asset.id}: texture` });
  return { record: opts.dryRun ? record : next, notes, sheet: opts.dryRun ? textures : await joinSheets(textures, await modelSheet(project, asset.id)) };
}

/**
 * The fitted still seen through its fit: each of its pixels and the texture
 * coordinates the model shows there, so its colours can be laid on the
 * texture. Rendered at 3× the still's size, so each texel the still covers
 * gets a pixel; the radius fills the gaps between them.
 */
async function stillProjection(project: Project, asset: AssetRecord, record: ModelRecord): Promise<Projection> {
  const fit = record.fit;
  if (!fit) throw new Error(`"${asset.id}"'s model isn't fitted to a still yet: fit it (model_fit_view, or the Model page's Fit tab) to paint from the still.`);
  const [animation, direction, n] = (fit.frame ?? `stand/${fit.direction}/1`).split('/');
  const file = project.listFrameFiles(asset.id, 'raw', animation, direction)[Number(n || 1) - 1];
  if (!file) throw new Error(`The fitted still raw/${fit.frame ?? `stand/${fit.direction}/1`} is missing.`);
  const k = 3;
  const still = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const width = still.info.width * k;
  const height = still.info.height * k;
  const placed = fittedFrame(project, asset, record, { width: still.info.width, height: still.info.height });
  if (!placed) throw new Error(`Couldn't place "${asset.id}"'s fit on its still.`);
  const f = placed.frame;
  const frame = { width, height, scale: f.scale * k, origin: { x: f.origin.x * k, y: f.origin.y * k } };
  const model = await loadModel(modelPath(project, asset, record));
  const r = render(model.scene, cameraFor(model, placed.view, frame), { passes: ['mask'], model: frontMatrix(record.front.yaw), uvs: true });
  const colours = await sharp(still.data, { raw: { width: still.info.width, height: still.info.height, channels: 4 } }).resize(width, height, { kernel: 'nearest' }).raw().toBuffer();
  return { uvs: r.uvs!, colours, radius: 1 };
}

async function joinSheets(a: Buffer, b: Buffer): Promise<Buffer> {
  const [ma, mb] = [await sharp(a).metadata(), await sharp(b).metadata()];
  const width = Math.max(ma.width!, mb.width!);
  return sharp({ create: { width, height: ma.height! + mb.height!, channels: 4, background: '#ffffff' } })
    .composite([{ input: a, top: 0, left: 0 }, { input: b, top: ma.height!, left: 0 }])
    .png()
    .toBuffer();
}

// -----------------------------------------------------------------------------
// model_share
// -----------------------------------------------------------------------------

/**
 * One asset's model and rig on another: the GLBs (and clips) copied into its
 * models/, and the record with them, front and fit included. The asset it
 * replaces stays in its model history.
 */
export function shareModel(project: Project, opts: { from: string; to: string }): { record: ModelRecord; notes: string[] } {
  if (opts.from === opts.to) throw new Error('from and to are the same asset.');
  const source = project.asset(opts.from);
  const target = project.asset(opts.to);
  const record = modelOf(project, source);
  if (!record) throw new Error(`"${opts.from}" has no 3D model to share.`);
  const fromDir = project.assetDir(source.id);
  const toDir = project.assetDir(target.id);
  fs.mkdirSync(modelsDir(project, target.id), { recursive: true });
  const copy = (rel: string) => {
    const src = path.resolve(fromDir, rel);
    if (!fs.existsSync(src)) throw new Error(`"${opts.from}"'s ${rel} is missing.`);
    let out = rel.startsWith('models/') ? rel : `models/${path.basename(rel)}`;
    const dst = () => path.join(toDir, out);
    // a different file of the same name is already there: keep both
    if (fs.existsSync(dst()) && !fs.readFileSync(dst()).equals(fs.readFileSync(src))) out = path.join(path.dirname(out), `${source.id}-${path.basename(out)}`);
    fs.mkdirSync(path.dirname(dst()), { recursive: true });
    fs.copyFileSync(src, dst());
    return out;
  };
  const next: ModelRecord = structuredClone(record);
  next.file = copy(record.file);
  if (next.rig) {
    next.rig.file = copy(record.rig!.file);
    next.rig.clips = next.rig.clips.map(c => ({ ...c, file: copy(c.file) }));
  }
  project.replaceAsset(
    target.id,
    a => {
      if (a.model) a.modelHistory = archiveModel(a, a.model);
      a.model = next;
    },
    'model_share'
  );
  project.record({ assetId: source.id, op: 'model_share', note: `model shared with ${target.id}`, affectsExport: false });
  const notes = [`${target.id} now has ${opts.from}'s model (${next.file})${next.rig ? ` and rig (${next.rig.file}${next.rig.clips.length ? `, ${next.rig.clips.length} clips` : ''})` : ''}, front and fit included.`];
  if (source.canvas.width !== target.canvas.width || source.canvas.height !== target.canvas.height || source.pivot.x !== target.pivot.x || source.baselineY !== target.baselineY) {
    notes.push(`The canvases differ (${source.canvas.width}×${source.canvas.height} against ${target.canvas.width}×${target.canvas.height}), so the fit's scale is ${opts.from}'s: run model_fit_view on ${target.id} if its frames should match its own still.`);
  }
  return { record: next, notes };
}
