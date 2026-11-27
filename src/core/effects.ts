import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { Project } from './project.js';
import { Effect, PaletteSwapEffect, type AnimationCollision, type AssetRecord, type CollisionShape, type EffectType, type Variant } from './schema.js';
import { alphaBBox, decode, encode, flipAroundColumn, type Rgba } from '../image/raw.js';
import { applyEffect, applyEffects, EFFECT_ORDER, type EffectContext } from '../image/effects.js';

/**
 * Deterministic variants. An asset's `effects` are baked into every
 * normalised frame; its `variants` make extra animations from others
 * (walk + "hit" → walk-hit). Both are recipes on the record, applied at the
 * end of normalise_frames, so they survive re-normalising, re-generating and
 * pivot changes. While an asset has any, base/ keeps the frames as they were
 * before the effects, for walk QA and collision shapes.
 */

export const DEFAULT_VARIANT_NAME: Record<EffectType, string> = {
  hit_flash: 'hit',
  silhouette: 'silhouette',
  outline: 'outline',
  drop_shadow: 'shadow',
  palette_swap: 'alt',
};

export function derivedName(animation: string, variant: string) {
  return `${animation}-${variant}`;
}

function effectContext(project: Project, asset: AssetRecord): EffectContext {
  return { pixel: project.isPixelArt(asset), pivot: asset.pivot, baselineY: asset.baselineY };
}

function hasEffects(asset: AssetRecord) {
  const a = live(asset);
  return a.effects.length > 0 || Object.keys(a.variants).length > 0;
}

/** The effects and variants that are on: one turned off in the web app (Phase 12) is kept but not applied */
export function live(asset: AssetRecord): Pick<AssetRecord, 'effects' | 'variants'> {
  return { effects: asset.effects.filter(e => !e.off), variants: Object.fromEntries(Object.entries(asset.variants).filter(([, v]) => !v.off)) };
}

/** The source frames (1-based) a variant keeps of an animation of `count` frames: its list, else all */
export function variantFrames(v: Variant, animation: string, count: number): number[] | undefined {
  const list = Array.isArray(v.frames) ? v.frames : v.frames?.[animation];
  if (!list) return undefined;
  const kept = [...new Set(list)].filter(f => f <= count).sort((a, b) => a - b);
  return kept.length ? kept : undefined;
}

/** Source animations of a variant: its list, else every animation that isn't derived */
function variantSources(asset: AssetRecord, v: Variant): string[] {
  return v.animations ?? Object.keys(asset.animations).filter(a => !asset.animations[a].derived);
}

/**
 * One effect (or a variant's) on one frame before the effects, for the web
 * app's Finishing tab (Phase 12). `at` is "<animation>/<direction>/<n>".
 */
export async function previewEffect(project: Project, assetId: string, opts: { at?: string; index?: number; variant?: string }): Promise<Buffer> {
  const asset = project.asset(assetId);
  const effect = opts.variant !== undefined ? asset.variants[opts.variant]?.effect : opts.index !== undefined ? asset.effects[opts.index] : undefined;
  if (!effect) throw new Error(opts.variant !== undefined ? `"${assetId}" has no variant "${opts.variant}"` : `"${assetId}" has no effect ${opts.index}`);
  const plain = (anim: string, dir: string) => {
    const base = project.listFrameFiles(asset.id, 'base', anim, dir);
    return base.length ? base : project.listFrameFiles(asset.id, 'frames', anim, dir);
  };
  let [anim, dir, n] = (opts.at ?? '').split('/');
  if (!anim || !dir || !plain(anim, dir).length) {
    const onDisk = project.framesOnDisk(asset.id, 'frames');
    anim = Object.keys(onDisk).find(a => !asset.animations[a]?.derived) ?? Object.keys(onDisk)[0];
    dir = anim ? (asset.directions.find(d => onDisk[anim][d]) ?? Object.keys(onDisk[anim])[0]) : '';
    n = '1';
  }
  const files = anim && dir ? plain(anim, dir) : [];
  if (!files.length) throw new Error(`"${assetId}" has no normalised frames: run normalise_frames first`);
  const file = files[Math.min(files.length, Math.max(1, Number(n) || 1)) - 1];
  return encode(applyEffect(await decode(file), { ...effect, off: undefined } as Effect, effectContext(project, asset)).img);
}

export type EffectsResult = {
  /** derived animations written, per direction */
  derived: { animation: string; direction: string; frames: number; from: string; variant: string }[];
  /** "<anim>/<dir>" → problems (e.g. pixels clipped at the canvas edge) */
  warnings: Record<string, string[]>;
};

/**
 * Apply the asset's effects and variants to freshly normalised animations
 * (frames/ holds the plain normalised frames when this is called). Also drops
 * derived animations whose variant is gone.
 */
export async function applyAssetEffects(project: Project, assetId: string, animations: string[]): Promise<EffectsResult> {
  let asset = project.asset(assetId);
  const result: EffectsResult = { derived: [], warnings: {} };
  const ctx = effectContext(project, asset);
  const on = live(asset);
  const pre = on.effects.filter(e => EFFECT_ORDER[e.type] < EFFECT_ORDER.drop_shadow);
  const shadows = on.effects.filter(e => e.type === 'drop_shadow');
  const onDisk = project.framesOnDisk(asset.id, 'frames');
  const warn = (key: string, msg: string) => (result.warnings[key] ??= []).push(msg);

  for (const anim of animations) {
    const dirs = onDisk[anim];
    if (!dirs) continue;
    if (!hasEffects(asset)) {
      project.removeFrames(asset.id, 'base', anim, '');
      continue;
    }
    const spec = asset.animations[anim];
    for (const [dir, files] of Object.entries(dirs)) {
      const base = files.map(f => fs.readFileSync(f));
      project.writeFrames(asset.id, 'base', anim, dir, base);
      const decoded = await Promise.all(base.map(b => decode(b)));
      // the model's shadow, rendered with the frames (drop_shadow { shape: 'model' })
      const modelShadow = shadows.some(e => e.type === 'drop_shadow' && e.shape === 'model') ? await shadowFrames(project, asset, anim, dir, decoded.length) : undefined;
      if (modelShadow && !modelShadow.some(Boolean)) warn(`${anim}/${dir}`, `no model shadow: render ${dir} from the model (generate_rotation { method: 'model' }) to have one`);
      const at = (i: number): EffectContext => (modelShadow?.[i] ? { ...ctx, shadow: modelShadow[i] } : ctx);

      if (on.effects.length) {
        let clipped = 0;
        const out: Buffer[] = [];
        for (const [i, img] of decoded.entries()) {
          const r = applyEffects(img, on.effects, at(i));
          clipped += r.clipped;
          out.push(await encode(r.img));
        }
        project.writeFrames(asset.id, 'frames', anim, dir, out);
        if (clipped) warn(`${anim}/${dir}`, `effects cut off at the canvas edge (${clipped} px): enlarge the canvas or move the pivot`);
      }

      for (const [name, v] of Object.entries(on.variants)) {
        if (!variantSources(asset, v).includes(anim)) continue;
        const target = derivedName(anim, name);
        const withShadow = v.shadow ?? v.effect.type !== 'silhouette';
        const keep = variantFrames(v, anim, decoded.length);
        let clipped = 0;
        const out: Buffer[] = [];
        for (const [i, img] of decoded.entries()) {
          if (keep && !keep.includes(i + 1)) continue;
          const p = applyEffects(img, pre, ctx);
          const e = applyEffect(p.img, v.effect, ctx);
          const s = withShadow ? applyEffects(e.img, shadows, at(i)) : { img: e.img, clipped: 0 };
          clipped += p.clipped + e.clipped + s.clipped;
          out.push(await encode(s.img));
        }
        project.writeFrames(asset.id, 'frames', target, dir, out);
        if (clipped) warn(`${target}/${dir}`, `effects cut off at the canvas edge (${clipped} px)`);
        result.derived.push({ animation: target, direction: dir, frames: out.length, from: anim, variant: name });
      }
    }
    for (const [name, v] of Object.entries(on.variants)) {
      if (!variantSources(asset, v).includes(anim)) continue;
      const target = derivedName(anim, name);
      const count = Math.max(0, ...Object.values(dirs).map(f => f.length));
      const keep = variantFrames(v, anim, count);
      // a variant of some frames is a set of stills, swapped in at those frames, never played through
      asset = project.updateAsset(asset.id, {
        animations: { [target]: { frames: keep?.length ?? spec?.frames ?? 1, fps: spec?.fps ?? 10, mode: spec?.mode ?? 'repeat', derived: { from: anim, variant: name, ...(keep ? { frames: keep } : {}) } } },
      });
      // only an existing key may be cleared: frames from an earlier call that are no longer wanted
      if (!keep && asset.animations[target]?.derived?.frames) asset = project.replaceAsset(asset.id, a => void delete a.animations[target].derived!.frames, 'variant_frames').asset;
    }
  }

  // derived animations whose variant (or source) is gone
  for (const [name, spec] of Object.entries(asset.animations)) {
    if (!spec.derived) continue;
    const v = live(asset).variants[spec.derived.variant];
    if (v && variantSources(asset, v).includes(spec.derived.from) && asset.animations[spec.derived.from]) continue;
    fs.rmSync(path.join(project.assetDir(asset.id), 'frames', name), { recursive: true, force: true });
    asset = project.updateAsset(asset.id, { animations: { [name]: null } });
  }
  if (!hasEffects(asset)) fs.rmSync(path.join(project.assetDir(asset.id), 'base'), { recursive: true, force: true });
  return result;
}

/**
 * The model's shadow for each frame of a set, at the canvas size: rendered
 * beside the frames at the working scale (shadow/), scaled as normalise scales
 * model renders (a flipped direction has its own; failing that its source's, flipped). An animation with no shadow
 * of its own uses its direction's from the default animation (an object's
 * still); a frame past the last shadow uses the last.
 */
async function shadowFrames(project: Project, asset: AssetRecord, animation: string, direction: string, count: number): Promise<(Rgba | undefined)[]> {
  // its own when it has one (a flipped direction's shadow still falls away from the light), else its source's flipped
  const own = (d: string) => {
    const files = project.listFrameFiles(asset.id, 'shadow', animation, d);
    return files.length ? files : project.listFrameFiles(asset.id, 'shadow', asset.defaultAnimation ?? 'stand', d);
  };
  let files = own(direction);
  const from = files.length ? undefined : asset.mirror[direction];
  if (from) files = own(from);
  if (!files.length) return Array(count).fill(undefined);
  const pixel = project.isPixelArt(asset);
  const scaled = await Promise.all(
    files.map(async f => {
      const img = await decode(await sharp(f).resize(asset.canvas.width, asset.canvas.height, { fit: 'fill', kernel: pixel ? 'nearest' : 'lanczos3' }).png().toBuffer());
      return from ? flipAroundColumn(img, asset.pivot.x) : img;
    })
  );
  return Array.from({ length: count }, (_, i) => scaled[Math.min(i, scaled.length - 1)]);
}

// -----------------------------------------------------------------------------
// Setting effects
// -----------------------------------------------------------------------------

export type SetEffectOptions = {
  assetId: string;
  effect: Effect;
  /** bake into every frame (one effect of each type), or make variant animations */
  as: 'bake' | 'variant';
  /** variant name, the suffix of its animations (default by effect: hit, silhouette, outline, shadow, alt) */
  name?: string;
  animations?: string[];
  shadow?: boolean;
  /** variant: only these frames (1-based), for every animation or per animation */
  frames?: Variant['frames'];
  remove?: boolean;
};

/** The sprite's median content width over its default animation, which the drop shadow ellipse is sized from */
async function contentWidth(project: Project, asset: AssetRecord): Promise<number | undefined> {
  const stage = fs.existsSync(path.join(project.assetDir(asset.id), 'base')) ? 'base' : 'frames';
  const onDisk = project.framesOnDisk(asset.id, stage);
  const anim = asset.defaultAnimation && onDisk[asset.defaultAnimation] ? asset.defaultAnimation : Object.keys(onDisk).find(a => !asset.animations[a]?.derived);
  if (!anim) return undefined;
  const widths: number[] = [];
  for (const files of Object.values(onDisk[anim])) {
    for (const f of files) {
      const img = await decode(f);
      const box = alphaBBox(img, 64);
      if (box) widths.push(box.right - box.left + 1);
    }
  }
  if (!widths.length) return undefined;
  widths.sort((a, b) => a - b);
  return widths[Math.floor(widths.length / 2)];
}

/**
 * Add, replace or remove a baked effect or a variant, then re-normalise (local
 * and free) if the asset has normalised frames, so the change shows at once.
 */
export async function setEffect(
  project: Project,
  opts: SetEffectOptions,
  normalise: (assetId: string) => Promise<unknown>
): Promise<{ asset: AssetRecord; changed: string[]; renormalised: boolean; summary: string }> {
  const asset = project.asset(opts.assetId);
  let effect = Effect.parse(opts.effect);
  let summary: string;
  // replaced whole rather than deep-merged, so nothing from an earlier effect of the same name lingers
  let change: (next: AssetRecord) => void;

  if (effect.type === 'drop_shadow' && effect.shape === 'ellipse' && effect.width === undefined && !opts.remove) {
    const body = await contentWidth(project, asset);
    // as wide as the body: a narrower one disappears behind the legs
    const width = effect.width ?? Math.max(3, body ?? Math.round(asset.canvas.width / 2));
    const height = effect.height ?? Math.max(3, Math.round(width / 3));
    // centred on the baseline when there's room under it; otherwise raised until its bottom is the last row
    const below = asset.canvas.height - 1 - asset.baselineY;
    const raise = effect.offset.y === 0 ? Math.min(0, below - Math.floor(height / 2)) : 0;
    effect = { ...effect, width, height, offset: { x: effect.offset.x, y: effect.offset.y + raise } };
  }

  if (opts.as === 'bake') {
    const others = asset.effects.filter(e => e.type !== effect.type);
    change = next => void (next.effects = opts.remove ? others : [...others, effect]);
    summary = opts.remove ? `Removed the baked ${effect.type}.` : `Baked ${effect.type} into every frame.`;
  } else {
    const name = opts.name ?? DEFAULT_VARIANT_NAME[effect.type];
    if (!opts.remove) {
      const sources = opts.animations ?? Object.keys(asset.animations).filter(a => !asset.animations[a].derived);
      for (const a of opts.animations ?? []) if (!asset.animations[a] || asset.animations[a].derived) throw new Error(`"${a}" isn't an animation of ${asset.id} that a variant can come from`);
      const clash = sources.map(a => derivedName(a, name)).find(n => asset.animations[n] && !asset.animations[n].derived);
      if (clash) throw new Error(`Variant "${name}" would overwrite the animation "${clash}"; choose another name`);
    }
    const variant = { effect, animations: opts.animations, shadow: opts.shadow, ...(opts.frames ? { frames: opts.frames } : {}) };
    change = next => (opts.remove ? void delete next.variants[name] : void (next.variants[name] = variant));
    summary = opts.remove
      ? `Removed variant "${name}".`
      : `Variant "${name}": ${(opts.animations ?? Object.keys(asset.animations).filter(a => !asset.animations[a].derived)).map(a => derivedName(a, name)).join(', ') || '(no animations yet)'}${opts.frames ? `, only frames ${Array.isArray(opts.frames) ? opts.frames.join(', ') : Object.entries(opts.frames).map(([a, f]) => `${a} ${f.join(', ')}`).join('; ')}` : ''}.`;
  }

  const { changed } = project.replaceAsset(asset.id, change, opts.as === 'bake' ? effect.type : `variant_${effect.type}`);
  const renormalise = changed.length > 0 && Object.keys(project.framesOnDisk(asset.id, 'frames')).length > 0;
  if (renormalise) await normalise(asset.id);
  return { asset: project.asset(asset.id), changed, renormalised: renormalise, summary };
}

// -----------------------------------------------------------------------------
// Palette-swapped copies
// -----------------------------------------------------------------------------

/**
 * A recoloured copy of an asset (e.g. an enemy's red variant): the source's
 * raw frames copied over and the swap baked in, so normalise_frames,
 * export and QA treat it as an asset of its own. Running it again for the
 * same copy refreshes its raw frames from the source.
 */
export async function paletteSwapAsset(
  project: Project,
  opts: { assetId: string; newId: string; effect: Extract<Effect, { type: 'palette_swap' }>; description?: string },
  normalise: (assetId: string) => Promise<unknown>
): Promise<{ asset: AssetRecord; refreshed: boolean }> {
  const source = project.asset(opts.assetId);
  const effect = PaletteSwapEffect.parse(opts.effect);
  let refreshed = false;
  if (project.hasAsset(opts.newId)) {
    const existing = project.asset(opts.newId);
    if (existing.derivedFrom?.assetId !== source.id) throw new Error(`Asset "${opts.newId}" already exists and isn't a palette swap of ${source.id}`);
    project.editAsset(existing.id, { effects: [...existing.effects.filter(e => e.type !== 'palette_swap'), effect] }, 'palette_swap');
    refreshed = true;
  } else {
    project.saveAsset({
      ...source,
      id: opts.newId,
      description: opts.description ?? `${source.description} (palette swap of ${source.id})`,
      effects: [...source.effects.filter(e => e.type !== 'palette_swap'), effect],
      status: 'draft',
      reviewNotes: undefined,
      provider: {},
      history: [],
      derivedFrom: { assetId: source.id },
    });
  }
  const from = path.join(project.assetDir(source.id), 'raw');
  const to = path.join(project.assetDir(opts.newId), 'raw');
  fs.rmSync(to, { recursive: true, force: true });
  if (fs.existsSync(from)) fs.cpSync(from, to, { recursive: true });
  project.record({ assetId: opts.newId, op: 'palette_swap', note: `${refreshed ? 'refreshed from' : 'copy of'} ${source.id}` });
  project.record({ assetId: source.id, op: 'palette_swap', note: `→ ${opts.newId}`, affectsExport: false });
  if (Object.keys(project.framesOnDisk(opts.newId, 'raw')).length) await normalise(opts.newId);
  return { asset: project.asset(opts.newId), refreshed };
}

// -----------------------------------------------------------------------------
// Collision shapes
// -----------------------------------------------------------------------------

export type CollisionOptions = {
  assetId: string;
  /** box: the sprite's bounds; feet: the bottom band (top-down / 3/4 movement); circle; polygon: convex hull */
  shape: 'box' | 'feet' | 'circle' | 'polygon';
  /** animations to cover (default: the default animation, else the first) */
  animations?: string[];
  /** directions to cover (default: all) */
  directions?: string[];
  /** frames to cover, 1-based (default: all) */
  frames?: number[];
  /** feet: share of the sprite's height (default 0.25) */
  feet?: number;
  /** px to shrink the shape by on every side (default 0) */
  inset?: number;
  /** polygon: most points (default 8) */
  maxPoints?: number;
  /** alpha above which a pixel counts (default 64) */
  threshold?: number;
};

/** Union of the visible pixels over the chosen frames (pre-effect frames when the asset has effects) */
async function unionMask(project: Project, asset: AssetRecord, opts: CollisionOptions): Promise<Uint8Array> {
  const stage = fs.existsSync(path.join(project.assetDir(asset.id), 'base')) ? 'base' : 'frames';
  const onDisk = project.framesOnDisk(asset.id, stage);
  const fallback = asset.defaultAnimation && onDisk[asset.defaultAnimation] ? asset.defaultAnimation : Object.keys(onDisk).find(a => !asset.animations[a]?.derived);
  const animations = opts.animations ?? (fallback ? [fallback] : []);
  if (!animations.length) throw new Error(`"${asset.id}" has no normalised frames. Run normalise_frames first.`);
  const { width, height } = asset.canvas;
  const mask = new Uint8Array(width * height);
  const threshold = opts.threshold ?? 64;
  let frames = 0;
  for (const anim of animations) {
    const dirs = onDisk[anim];
    if (!dirs) throw new Error(`No normalised frames for "${anim}"`);
    for (const [dir, files] of Object.entries(dirs)) {
      if (opts.directions && !opts.directions.includes(dir)) continue;
      for (const [i, f] of files.entries()) {
        if (opts.frames && !opts.frames.includes(i + 1)) continue;
        const img = await decode(f);
        if (img.width !== width || img.height !== height) continue;
        for (let p = 0; p < width * height; p++) if (img.data[p * 4 + 3] > threshold) mask[p] = 1;
        frames++;
      }
    }
  }
  if (!frames) throw new Error('No frames matched the animations and directions given');
  return mask;
}

type Pt = { x: number; y: number };

function cross(o: Pt, a: Pt, b: Pt) {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** Convex hull (monotone chain) of points, counter-clockwise in screen space */
export function convexHull(points: Pt[]): Pt[] {
  const pts = [...new Map(points.map(p => [`${p.x},${p.y}`, p])).values()].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const lower: Pt[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (const p of [...pts].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Drop the vertex whose removal loses the least area until at most n remain */
export function simplifyHull(hull: Pt[], n: number): Pt[] {
  const pts = [...hull];
  while (pts.length > Math.max(3, n)) {
    let best = 0;
    let bestArea = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i - 1 + pts.length) % pts.length];
      const c = pts[(i + 1) % pts.length];
      const area = Math.abs(cross(a, pts[i], c)) / 2;
      if (area < bestArea) {
        bestArea = area;
        best = i;
      }
    }
    pts.splice(best, 1);
  }
  return pts;
}

export async function computeCollision(project: Project, opts: CollisionOptions): Promise<CollisionShape> {
  const asset = project.asset(opts.assetId);
  const mask = await unionMask(project, asset, opts);
  const { width } = asset.canvas;
  const height = asset.canvas.height;
  let left = width,
    top = height,
    right = -1,
    bottom = -1;
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    const x = p % width;
    const y = (p - x) / width;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  if (right < 0) throw new Error('The frames are empty');
  const inset = opts.inset ?? 0;

  if (opts.shape === 'feet') {
    const band = Math.max(1, Math.round((bottom - top + 1) * (opts.feet ?? 0.25)));
    const y0 = bottom - band + 1;
    let fl = width,
      fr = -1;
    for (let y = y0; y <= bottom; y++) {
      for (let x = 0; x < width; x++) {
        if (mask[y * width + x]) {
          fl = Math.min(fl, x);
          fr = Math.max(fr, x);
        }
      }
    }
    return insetRect({ x: fl, y: y0, width: fr - fl + 1, height: band }, inset);
  }
  if (opts.shape === 'box') return insetRect({ x: left, y: top, width: right - left + 1, height: bottom - top + 1 }, inset);
  if (opts.shape === 'circle') {
    const w = right - left + 1;
    const h = bottom - top + 1;
    return { type: 'circle', x: left + w / 2, y: top + h / 2, radius: Math.max(0, (w + h) / 4 - inset) };
  }
  // polygon: hull of the pixels' outer corners
  const corners: Pt[] = [];
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    const x = p % width;
    const y = (p - x) / width;
    const edge = x === 0 || y === 0 || x === width - 1 || y === height - 1 || !mask[p - 1] || !mask[p + 1] || !mask[p - width] || !mask[p + width];
    if (edge) corners.push({ x, y }, { x: x + 1, y }, { x, y: y + 1 }, { x: x + 1, y: y + 1 });
  }
  const hull = simplifyHull(convexHull(corners), opts.maxPoints ?? 8);
  return { type: 'polygon', points: hull };
}

function insetRect(r: { x: number; y: number; width: number; height: number }, inset: number): CollisionShape {
  const i = Math.max(0, Math.min(inset, Math.floor((Math.min(r.width, r.height) - 1) / 2)));
  return { type: 'rect', x: r.x + i, y: r.y + i, width: r.width - 2 * i, height: r.height - 2 * i };
}

/** A shape flipped about the pivot's pixel column, as a mirrored direction's frames are (2·pivot + 1 − x) */
export function mirrorShape(shape: CollisionShape, pivotX: number): CollisionShape {
  const m = (x: number) => 2 * pivotX + 1 - x;
  if (shape.type === 'rect') return { ...shape, x: m(shape.x + shape.width) };
  if (shape.type === 'circle') return { ...shape, x: m(shape.x) };
  return { type: 'polygon', points: [...shape.points].reverse().map(p => ({ x: m(p.x), y: p.y })) };
}

/**
 * Per-animation collision (Phase 19): one shape over the chosen directions,
 * or one each (`perDirection`), the flipped directions mirrored from their
 * source's. Frames (1-based) limit both the pixels measured and where it applies.
 */
export async function computeAnimationCollision(project: Project, opts: Omit<CollisionOptions, 'animations'> & { animation: string; perDirection?: boolean }): Promise<AnimationCollision> {
  const asset = project.asset(opts.assetId);
  const onDisk = project.framesOnDisk(asset.id, fs.existsSync(path.join(project.assetDir(asset.id), 'base')) ? 'base' : 'frames');
  if (!onDisk[opts.animation]) throw new Error(`No normalised frames for "${opts.animation}". Run normalise_frames first.`);
  const frames = opts.frames?.length ? { frames: [...new Set(opts.frames)].sort((a, b) => a - b) } : {};
  if (!opts.perDirection) return { shape: await computeCollision(project, { ...opts, animations: [opts.animation] }), ...frames };
  const directions: Record<string, CollisionShape> = {};
  const wanted = opts.directions ?? asset.directions;
  for (const d of wanted) {
    if (asset.mirror[d] || !onDisk[opts.animation][d]) continue;
    directions[d] = await computeCollision(project, { ...opts, animations: [opts.animation], directions: [d] });
  }
  for (const d of wanted) {
    const from = asset.mirror[d];
    if (from && directions[from]) directions[d] = mirrorShape(directions[from], asset.pivot.x);
  }
  if (!Object.keys(directions).length) throw new Error(`No frames of "${opts.animation}" in ${wanted.join(', ')}.`);
  return { directions, ...frames };
}

/**
 * The <id>-collision item: the asset's shape as it always was (relative to the
 * pivot), and with per-animation ones an `animations` map beside it, each with
 * its shape, its directions' shapes and its frames (0-based, as the game counts them).
 */
export function collisionItem(asset: AssetRecord): Record<string, unknown> | undefined {
  const keyed = Object.entries(asset.collisions ?? {});
  if (!asset.collision && !keyed.length) return undefined;
  const base = asset.collision ? collisionForExport(asset, asset.collision) : {};
  if (!keyed.length) return base;
  return {
    ...base,
    animations: Object.fromEntries(
      keyed.map(([anim, c]) => [
        anim,
        {
          ...(c.shape ? { shape: collisionForExport(asset, c.shape) } : {}),
          ...(c.directions ? { directions: Object.fromEntries(Object.entries(c.directions).map(([d, s]) => [d, collisionForExport(asset, s)])) } : {}),
          ...(c.frames ? { frames: c.frames.map(f => f - 1) } : {}),
        },
      ])
    ),
  };
}

/** The shape relative to the pivot (sprite origin), as exported for the game */
export function collisionForExport(asset: AssetRecord, shape: CollisionShape) {
  const { x: px, y: py } = asset.pivot;
  if (shape.type === 'rect') return { ...shape, x: shape.x - px, y: shape.y - py };
  if (shape.type === 'circle') return { ...shape, x: shape.x - px, y: shape.y - py };
  return { type: 'polygon', points: shape.points.map(p => ({ x: p.x - px, y: p.y - py })) };
}

/** A frame scaled up with the shape drawn over it, for review */
export async function collisionPreview(project: Project, asset: AssetRecord, shape: CollisionShape, at: { animation?: string; direction?: string; frame?: number } = {}): Promise<Buffer> {
  const stage = fs.existsSync(path.join(project.assetDir(asset.id), 'base')) ? 'base' : 'frames';
  const onDisk = project.framesOnDisk(asset.id, stage);
  const anim = at.animation && onDisk[at.animation] ? at.animation : asset.defaultAnimation && onDisk[asset.defaultAnimation] ? asset.defaultAnimation : Object.keys(onDisk)[0];
  // a flipped direction shows its source's frame, flipped
  const wanted = at.direction && anim && (onDisk[anim][at.direction] || onDisk[anim][asset.mirror[at.direction]]) ? at.direction : undefined;
  const dir = wanted ?? (anim ? asset.directions.find(d => onDisk[anim][d]) : undefined);
  const source = dir && asset.mirror[dir] && !onDisk[anim!]?.[dir] ? asset.mirror[dir] : dir;
  const { width, height } = asset.canvas;
  const k = Math.max(1, Math.min(8, Math.floor(480 / Math.max(width, height))));
  const files = anim && source ? onDisk[anim][source] : undefined;
  let frame: Rgba | undefined = files ? await decode(files[Math.min(files.length, Math.max(1, at.frame ?? 1)) - 1]) : undefined;
  if (frame && dir && source !== dir) frame = flipAroundColumn(frame, asset.pivot.x);
  const base = frame
    ? await sharp(await encode(frame)).resize(width * k, height * k, { kernel: project.isPixelArt(asset) ? 'nearest' : 'lanczos3' }).png().toBuffer()
    : await sharp({ create: { width: width * k, height: height * k, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const style = 'fill="rgba(0,200,120,0.25)" stroke="#00c878" stroke-width="2"';
  const s =
    shape.type === 'rect'
      ? `<rect x="${shape.x * k}" y="${shape.y * k}" width="${shape.width * k}" height="${shape.height * k}" ${style}/>`
      : shape.type === 'circle'
        ? `<circle cx="${shape.x * k}" cy="${shape.y * k}" r="${shape.radius * k}" ${style}/>`
        : `<polygon points="${shape.points.map(p => `${p.x * k},${p.y * k}`).join(' ')}" ${style}/>`;
  const pivot = `<path d="M${(asset.pivot.x + 0.5) * k - 6} ${(asset.pivot.y + 0.5) * k}h12M${(asset.pivot.x + 0.5) * k} ${(asset.pivot.y + 0.5) * k - 6}v12" stroke="#0090ff" stroke-width="2"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width * k}" height="${height * k}">${s}${pivot}</svg>`;
  return sharp({ create: { width: width * k, height: height * k, channels: 4, background: { r: 235, g: 235, b: 235, alpha: 1 } } })
    .composite([{ input: base }, { input: Buffer.from(svg) }])
    .png()
    .toBuffer();
}
