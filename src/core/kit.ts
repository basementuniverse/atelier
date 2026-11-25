// Character kits (Phase 13): a body, a head and slots for parts, with the parts placed on every
// frame from the rig rather than found by template matching across the whole frame, and the head
// locked so it's the same in every frame. It takes over what the Recycling Centre's people.py did.
//
//   kit asset   kind 'kit': its frames are the parts, cut from their paintings over the bare head,
//               at the head's size (its canvas and directions), with the neck as the pivot
//   bodies      their own assets; each frame gets an anchor (the neck point, the head's size
//               against the stand's, its tilt), and normalise_frames puts the bare head back on
//               at the anchor (the head lock) unless `lock[body]` is false
import fs from 'node:fs';
import type { Project } from './project.js';
import { KitRecord, type AssetRecord, type KitAnchor, type KitPart, type TintBand } from './schema.js';
import { applyMirror } from './pipeline.js';
import { blank, decode, encode, flipHorizontal, type Rgba } from '../image/raw.js';
import {
  and,
  bandMask,
  blur,
  closing,
  countMask,
  dilate,
  drawPlaced,
  emptyMask,
  fillHoles,
  findHead,
  headOf,
  headTemplate,
  keepLarge,
  maskOf,
  not,
  opening,
  or,
  placeMask,
  type Mask,
  type Placement,
} from '../image/kitops.js';

// -----------------------------------------------------------------------------
// The record
// -----------------------------------------------------------------------------

export function isKit(asset: AssetRecord): boolean {
  return asset.kind === 'kit' && !!asset.kit;
}

export function kitOf(project: Project, id: string): { asset: AssetRecord; kit: KitRecord } {
  const asset = project.asset(id);
  if (!isKit(asset)) throw new Error(`"${id}" isn't a kit (kind 'kit'): kit_create makes one`);
  return { asset, kit: asset.kit! };
}

/** The kits a body belongs to */
export function kitsOfBody(project: Project, bodyId: string): { asset: AssetRecord; kit: KitRecord }[] {
  return project
    .listAssets()
    .filter(a => isKit(a) && a.kit!.bodies.includes(bodyId))
    .map(a => ({ asset: a, kit: a.kit! }));
}

/** Everything a kit names exists: its bodies, head and parts' assets and slots, its tint keys */
export function checkKit(project: Project, kit: KitRecord): string[] {
  const missing = (id: string) => !project.hasAsset(id);
  for (const b of kit.bodies) if (missing(b)) throw new Error(`No body asset "${b}"`);
  if (missing(kit.head.asset)) throw new Error(`No head asset "${kit.head.asset}"`);
  const head = project.asset(kit.head.asset);
  const warnings: string[] = [];
  for (const [name, part] of Object.entries(kit.parts)) {
    if (!kit.slots[part.slot]) throw new Error(`Part "${name}": no slot "${part.slot}" (slots: ${Object.keys(kit.slots).join(', ') || 'none'})`);
    if (missing(part.asset)) throw new Error(`Part "${name}": no asset "${part.asset}"`);
    for (const other of Object.values(part.borrow ?? {})) if (!kit.parts[other]) throw new Error(`Part "${name}" borrows from "${other}", which isn't a part`);
    if (!project.framesOnDisk(part.asset, 'raw')[part.animation]) warnings.push(`Part "${name}": ${part.asset} has no raw frames for "${part.animation}" yet`);
  }
  for (const [name, slot] of Object.entries(kit.slots)) {
    for (const t of [slot.tint ?? []].flat()) if (!kit.tints[t]) throw new Error(`Slot "${name}": no tint "${t}" (tints: ${Object.keys(kit.tints).join(', ') || 'none'})`);
    for (const c of slot.clips ?? []) if (!kit.slots[c]) throw new Error(`Slot "${name}" clips "${c}", which isn't a slot`);
    for (const d of slot.directions === 'all' ? [] : slot.directions) if (!head.directions.includes(d)) throw new Error(`Slot "${name}": the head has no direction "${d}"`);
  }
  for (const [a, b] of Object.entries(kit.rules.underHat)) if (!kit.parts[a] || !kit.parts[b]) throw new Error(`underHat ${a} → ${b}: both must be parts`);
  for (const [body, keys] of Object.entries(kit.bodyTints)) for (const k of keys) if (!kit.tints[k]) throw new Error(`Body "${body}": no tint "${k}"`);
  const dirs = new Set(project.asset(kit.bodies[0]).directions);
  for (const b of kit.bodies.slice(1)) if (project.asset(b).directions.some(d => !dirs.has(d))) warnings.push(`${b}'s directions differ from ${kit.bodies[0]}'s`);
  return warnings;
}

export type KitInput = { id: string; description?: string } & Partial<Omit<KitRecord, 'anchors' | 'joints' | 'sweep'>> & Pick<KitRecord, 'bodies' | 'head'>;

/** A new kit asset. Its canvas, directions and mirroring are the head's; its frames are the parts, cut */
export async function createKit(project: Project, input: KitInput): Promise<{ asset: AssetRecord; warnings: string[] }> {
  const { id, description, ...rest } = input;
  const kit = KitRecord.parse(rest);
  const warnings = checkKit(project, kit);
  const head = project.asset(kit.head.asset);
  if (project.hasAsset(id)) throw new Error(`Asset "${id}" already exists`);
  project.createAsset({
    id,
    kind: 'kit',
    description: description ?? `a character kit: ${kit.bodies.join(', ')} with ${kit.head.asset}`,
    canvas: head.canvas,
    pivot: { x: Math.round(kit.head.neck.x), y: Math.round(kit.head.neck.y) },
    baselineY: Math.min(head.canvas.height - 1, Math.round(kit.head.neck.y)),
    directions: head.directions,
    mirror: head.mirror,
  });
  project.editAsset(id, { kit }, 'kit_create');
  if (Object.keys(kit.parts).length) warnings.push(...(await cutKitParts(project, id)).notes);
  return { asset: project.asset(id), warnings };
}

/**
 * Change a kit: a patch deep-merged into its record (null deletes a key). Parts
 * that changed (or every part, with `recut`) are cut again.
 */
export async function updateKit(project: Project, id: string, patch: Record<string, unknown>, opts: { recut?: boolean } = {}): Promise<{ changed: string[]; warnings: string[] }> {
  const before = kitOf(project, id).kit;
  const r = project.editAsset(id, { kit: patch }, 'kit_update');
  const kit = kitOf(project, id).kit;
  const warnings = checkKit(project, kit);
  const changedParts = opts.recut
    ? Object.keys(kit.parts)
    : Object.keys(kit.parts).filter(p => JSON.stringify(kit.parts[p]) !== JSON.stringify(before.parts[p]) || r.changed.some(c => /^kit\.(slots|cut|skirt|head)/.test(c)));
  const gone = Object.keys(before.parts).filter(p => !kit.parts[p]);
  for (const p of gone) {
    for (const store of ['raw', 'frames'] as const) for (const d of project.asset(id).directions) project.removeFrames(id, store, p, d);
    project.replaceAsset(id, a => void delete a.animations[p], 'kit_update');
  }
  if (changedParts.length) warnings.push(...(await cutKitParts(project, id, changedParts)).notes);
  return { changed: r.changed, warnings };
}

// -----------------------------------------------------------------------------
// Heads and anchors
// -----------------------------------------------------------------------------

/** The frames a body's anchors are tracked on: before the head lock, when there's been one */
function trackFrames(project: Project, body: string, animation: string, direction: string): string[] {
  const unlocked = project.listFrameFiles(body, 'unlocked', animation, direction);
  return unlocked.length ? unlocked : project.listFrameFiles(body, 'frames', animation, direction);
}

/** The body's still in a direction (its stand, before any lock) and its head */
async function standHead(project: Project, body: AssetRecord, direction: string) {
  const anim = body.animations.stand || project.framesOnDisk(body.id, 'frames').stand ? 'stand' : body.defaultAnimation;
  const file = anim ? trackFrames(project, body.id, anim, direction)[0] : undefined;
  if (!file) return undefined;
  const still = await decode(file);
  const head = headOf(still);
  return head ? { still, head, template: headTemplate(still, head) } : undefined;
}

/** The bare head in a direction, as the kit paints parts over it: flipped for a flipped direction */
export async function headImage(project: Project, kit: KitRecord, direction: string): Promise<{ img: Rgba; neck: { x: number; y: number } } | undefined> {
  const head = project.asset(kit.head.asset);
  const source = head.mirror[direction] ?? direction;
  const file = project.listFrameFiles(head.id, 'raw', 'stand', source)[0] ?? project.listFrameFiles(head.id, 'raw', head.defaultAnimation ?? 'stand', source)[0];
  if (!file) return undefined;
  let img = await decode(file);
  let neck = { ...kit.head.neck };
  if (head.mirror[direction]) {
    img = flipHorizontal(img);
    neck = { x: img.width - neck.x, y: neck.y };
  }
  return { img, neck };
}

/**
 * Where a point lands in a flipped direction: normalised frames are flipped
 * about the pivot's column (pixel x → 2·pivot − x), so a point at x lands at
 * 2·pivot + 1 − x.
 */
export const mirrorX = (pivotX: number, x: number) => 2 * pivotX + 1 - x;

/** A body's anchors in any direction: a flipped one mirrors its source's as its frames are flipped */
export function anchorsFor(project: Project, kit: KitRecord, bodyId: string, animation: string, direction: string): KitAnchor[] | undefined {
  const body = project.asset(bodyId);
  const own = kit.anchors[bodyId]?.[animation]?.[direction];
  if (own) return own;
  const source = body.mirror[direction];
  const from = source ? kit.anchors[bodyId]?.[animation]?.[source] : undefined;
  return from?.map(a => ({ ...a, x: mirrorX(body.pivot.x, a.x), rotation: -a.rotation }));
}

/** Where the head (and its parts) go on a frame: at the drawn head's size, or the stand's once the head is locked */
export function headPlacement(kit: KitRecord, bodyId: string, anchor: KitAnchor, neck: { x: number; y: number }): Placement {
  const locked = kit.lock[bodyId] !== false;
  return { from: neck, to: { x: anchor.x, y: anchor.y }, scale: (locked ? 1 : anchor.scale) / kit.head.scale, rotation: anchor.rotation };
}

const HEAD_JOINTS = ['neck', 'head'] as const;

export type TrackResult = { bodies: Record<string, { frames: number; rig: number; search: number; worst?: { where: string; cost: number } }>; notes: string[] };

/**
 * Anchors for every frame of each body: the neck point, the head's size against
 * the stand's and its tilt. With a rigged model, the rig's neck and head joints
 * at that frame of the animation's motion (its `action`, model:motion:<id>) seed a
 * narrow search, mapped through the figures' boxes; with none, the head is
 * searched for over the top half of the figure. Joint slots (a held item) get the
 * rig's joint per frame. Kept on the kit, and as each body's `head` and
 * `head-axis` attachment keyframes, which sprite moves and the Asset page draws.
 */
export async function trackAnchors(project: Project, kitId: string, opts: { bodies?: string[]; animations?: string[] } = {}): Promise<TrackResult> {
  const { kit } = kitOf(project, kitId);
  const result: TrackResult = { bodies: {}, notes: [] };
  const anchors = structuredClone(kit.anchors);
  const joints = structuredClone(kit.joints);
  const jointSlots = [...new Set(Object.values(kit.slots).map(s => s.joint).filter((j): j is string => !!j))];
  const { assetRig, performanceOf, frameAt, projectRigJoints, figureOfImage } = await import('./rigmodel.js');
  const { directionView } = await import('./render.js');

  for (const bodyId of opts.bodies ?? kit.bodies) {
    const body = project.asset(bodyId);
    const stats = (result.bodies[bodyId] = { frames: 0, rig: 0, search: 0 } as TrackResult['bodies'][string]);
    let rig: Awaited<ReturnType<typeof assetRig>> | undefined;
    try {
      if (body.model?.rig?.humanoid) rig = await assetRig(project, body);
    } catch (e) {
      result.notes.push(`${bodyId}: the rig didn't load (${e instanceof Error ? e.message : e}), so heads are searched for`);
    }
    if (!rig) result.notes.push(`${bodyId}: no humanoid rig, so each head is searched for over the top of the figure (slower, and joints can't be followed)`);
    const L = rig?.loaded;
    const size = 200;
    const frame = L ? { width: size, height: size, origin: { x: size / 2, y: size * 0.85 }, scale: (size * 0.7) / Math.max(L.size[1], 1e-6) } : undefined;
    const animations = (opts.animations ?? Object.keys(project.framesOnDisk(bodyId, 'frames'))).filter(a => !body.animations[a]?.derived);
    for (const direction of body.directions.filter(d => !(d in body.mirror))) {
      const stand = await standHead(project, body, direction);
      if (!stand) {
        result.notes.push(`${bodyId}/${direction}: no stand still to take the head from`);
        continue;
      }
      const standAnchor: KitAnchor = { x: stand.head.neckX, y: stand.head.neckY, scale: 1, rotation: 0, how: 'stand' };
      // the rig at rest, on the stand: what the joints' projection is off by, as shares of the figure's height
      let view, rest;
      if (L && frame) {
        try {
          view = directionView(project, body, direction);
          const r = projectRigJoints(L, L.restWorlds, view, frame, rig!.front, [...HEAD_JOINTS, ...jointSlots]);
          const drawn = figureOfImage(stand.still);
          if (r.figure && drawn && r.points.neck && r.points.head) {
            const k = drawn.height / r.figure.height;
            const seed = { x: drawn.cx + (r.points.head.x - r.figure.cx) * k, y: drawn.bottom - (r.figure.bottom - r.points.head.y) * k };
            const angle = Math.atan2(r.points.head.y - r.points.neck.y, r.points.head.x - r.points.neck.x);
            rest = { dx: (standAnchor.x - seed.x) / drawn.height, dy: (standAnchor.y - seed.y) / drawn.height, angle };
          }
        } catch {
          view = undefined;
        }
      }
      for (const animation of animations) {
        const files = trackFrames(project, bodyId, animation, direction);
        if (!files.length) continue;
        const spec = body.animations[animation];
        const motion = spec?.action?.match(/^model:motion:(.+)$/)?.[1] ?? spec?.rendered?.motion;
        let perf;
        if (L && motion && rest && view) {
          try {
            perf = performanceOf(project, body, { motion, copy: false });
          } catch {
            perf = undefined;
          }
        }
        const list: KitAnchor[] = [];
        for (const [i, file] of files.entries()) {
          stats.frames++;
          if (animation === 'stand' && i === 0) {
            list.push(standAnchor);
            continue;
          }
          const img = await decode(file);
          let seed: { x: number; y: number; scale: number } | undefined;
          let rotation = 0;
          if (perf && L && frame && view && rest) {
            const r = projectRigJoints(L, perf.pose(L, frameAt(perf, i / files.length)), view, frame, rig!.front, [...HEAD_JOINTS, ...jointSlots]);
            const drawn = figureOfImage(img);
            if (r.figure && drawn && r.points.neck && r.points.head) {
              const k = drawn.height / r.figure.height;
              seed = {
                x: drawn.cx + (r.points.head.x - r.figure.cx) * k + rest.dx * drawn.height,
                y: drawn.bottom - (r.figure.bottom - r.points.head.y) * k + rest.dy * drawn.height,
                scale: 1,
              };
              rotation = Math.round(((Math.atan2(r.points.head.y - r.points.neck.y, r.points.head.x - r.points.neck.x) - rest.angle) * 180) / Math.PI * 10) / 10;
              for (const j of jointSlots) {
                const p = r.points[j];
                if (!p) continue;
                const at = { x: Math.round((drawn.cx + (p.x - r.figure.cx) * k) * 10) / 10, y: Math.round((drawn.bottom - (r.figure.bottom - p.y) * k) * 10) / 10 };
                ((((joints[j] ??= {})[bodyId] ??= {})[animation] ??= {})[direction] ??= [])[i] = at;
              }
            }
          }
          const found = findHead(img, stand.template, seed && { ...seed, rotation });
          if (!found) {
            list.push({ ...standAnchor, how: 'search', cost: undefined });
            continue;
          }
          if (seed) stats.rig++;
          else stats.search++;
          const anchor: KitAnchor = { x: found.x, y: found.y, scale: found.scale, rotation: found.rotation, cost: found.cost, how: seed ? 'rig' : 'search' };
          if (!stats.worst || found.cost > stats.worst.cost) stats.worst = { where: `${animation}/${direction}/${i + 1}`, cost: found.cost };
          list.push(anchor);
        }
        ((anchors[bodyId] ??= {})[animation] ??= {})[direction] = list;
      }
    }
  }
  project.replaceAsset(kitId, a => void Object.assign(a.kit!, { anchors, joints }), 'kit_anchors');
  syncHeadPoints(project, kitId, opts.bodies);
  return result;
}

/** How far the `head-axis` point sits from `head`, at the stand's size: its distance and direction give the head's size and tilt */
export const HEAD_AXIS = 100;

/**
 * Each body's `head` and `head-axis` attachment keyframes, from the kit's
 * anchors as the head ends up (the stand's size once locked): sprite moves them,
 * and KitSprite reads the head's size and tilt from the two.
 */
export function syncHeadPoints(project: Project, kitId: string, bodies?: string[]) {
  const { kit } = kitOf(project, kitId);
  for (const bodyId of bodies ?? kit.bodies) {
    const per = kit.anchors[bodyId];
    if (!per) continue;
    const locked = kit.lock[bodyId] !== false;
    project.replaceAsset(
      bodyId,
      next => {
        for (const animation of Object.keys(per)) {
          const spec = next.animations[animation];
          if (!spec) continue;
          const attachments = (spec.attachments ??= {});
          // flipped directions written too: exportKeyframes would mirror about the pivot pixel, a pixel off the frames' flip
          for (const direction of next.directions) {
            const list = anchorsFor(project, kit, bodyId, animation, direction);
            if (!list) continue;
            const keys = (point: 'head' | 'head-axis') =>
              list.map((a, frame) => {
                const s = locked ? 1 : a.scale;
                const r = (a.rotation * Math.PI) / 180;
                const x = point === 'head' ? a.x : a.x + Math.sin(r) * HEAD_AXIS * s;
                const y = point === 'head' ? a.y : a.y - Math.cos(r) * HEAD_AXIS * s;
                return { frame, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
              });
            const at = (attachments[direction] ??= {});
            at.head = keys('head');
            at['head-axis'] = keys('head-axis');
            for (const [joint, perBody] of Object.entries(kit.joints)) {
              const source = next.mirror[direction];
              const own = perBody[bodyId]?.[animation]?.[direction];
              const points = own ?? (source ? perBody[bodyId]?.[animation]?.[source]?.map(p => ({ x: mirrorX(next.pivot.x, p.x), y: p.y })) : undefined);
              if (points?.length) at[joint] = points.map((p, frame) => ({ frame, x: p.x, y: p.y }));
            }
          }
        }
        const stand = per.stand?.[next.defaultDirection ?? 's'] ?? Object.values(per.stand ?? {})[0];
        const first = stand?.[0] ?? Object.values(Object.values(per)[0] ?? {})[0]?.[0];
        if (first) {
          next.attachmentPoints.head = { x: Math.round(first.x), y: Math.round(first.y) };
          next.attachmentPoints['head-axis'] = { x: Math.round(first.x), y: Math.round(first.y - HEAD_AXIS) };
        }
        for (const joint of Object.keys(kit.joints)) if (!next.attachmentPoints[joint] && kit.joints[joint][bodyId]) next.attachmentPoints[joint] = { x: next.pivot.x, y: next.pivot.y };
      },
      'kit_anchors'
    );
  }
}

// -----------------------------------------------------------------------------
// The head lock
// -----------------------------------------------------------------------------

/**
 * Called by normalise_frames on a kit's body, before effects: keeps the frames
 * as normalised in `unlocked/` (what anchors are tracked on), then on every
 * frame that has an anchor, takes the drawn head out (the stand's head mask,
 * moved by the anchor, grown a little, above the neck only) and puts the bare
 * head back at the anchor at the stand's size, with a few rows of skin below
 * the neckline so no seam shows; the collar stays the body's. Flipped
 * directions are flipped again afterwards.
 */
export async function lockHeads(project: Project, assetId: string, animations: string[]): Promise<string[]> {
  const kits = kitsOfBody(project, assetId);
  if (!kits.length) return [];
  const { kit } = kits[0];
  const body = project.asset(assetId);
  const warnings: string[] = [];
  const drawn = body.directions.filter(d => !(d in body.mirror));
  // keep what normalising made, whatever happens next
  for (const animation of animations) {
    for (const d of drawn) {
      const files = project.listFrameFiles(assetId, 'frames', animation, d);
      if (files.length) project.writeFrames(assetId, 'unlocked', animation, d, files.map(f => fs.readFileSync(f)));
    }
  }
  if (kit.lock[assetId] === false) return [];
  const skin = kit.tints.skin;
  for (const animation of animations) {
    let locked = 0;
    for (const d of drawn) {
      const list = kit.anchors[assetId]?.[animation]?.[d];
      const files = project.listFrameFiles(assetId, 'unlocked', animation, d);
      if (!list || !files.length) continue;
      if (list.length !== files.length) {
        warnings.push(`${animation}/${d}: ${files.length} frames but ${list.length} anchors: kit_update { track: true } tracks them again; the head isn't locked until then`);
        continue;
      }
      const stand = await standHead(project, body, d);
      const head = await headImage(project, kit, d);
      if (!stand || !head) continue;
      const out: Buffer[] = [];
      for (const [i, file] of files.entries()) {
        out.push(await encode(lockFrame(await decode(file), kit, assetId, list[i], stand.head, head, skin)));
        locked++;
      }
      project.writeFrames(assetId, 'frames', animation, d, out);
    }
    if (locked) await applyMirror(project, project.asset(assetId), 'frames', animation);
  }
  return warnings;
}

/** One frame with its head locked */
export function lockFrame(
  img: Rgba,
  kit: KitRecord,
  bodyId: string,
  anchor: KitAnchor,
  stand: NonNullable<ReturnType<typeof headOf>>,
  head: { img: Rgba; neck: { x: number; y: number } },
  skin?: TintBand
): Rgba {
  const out = { width: img.width, height: img.height, data: Buffer.from(img.data) };
  // the drawn head, where the anchor says it is, a little bigger, above the neckline
  const drawnHead = dilate(placeMask(stand.mask, { from: { x: stand.neckX, y: stand.neckY }, to: anchor, scale: anchor.scale, rotation: anchor.rotation }, img.width, img.height), 2);
  const c = Math.cos((anchor.rotation * Math.PI) / 180), s = Math.sin((anchor.rotation * Math.PI) / 180);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = y * img.width + x;
      if (!drawnHead.data[i]) continue;
      // above the (tilted) neckline
      if ((x + 0.5 - anchor.x) * -s + (y + 0.5 - anchor.y) * c > 0) continue;
      out.data[i * 4 + 3] = 0;
    }
  }
  // the bare head: above its neck, plus `overlap` rows below it that are skin
  const below = kit.head.overlap * kit.head.scale;
  const keep = headKeep(kit, head, skin);
  drawPlaced(out, head.img, headPlacement(kit, bodyId, anchor, head.neck), keep);
  return out;
}

/**
 * Which of the bare head's pixels go onto a frame: above its neck, plus `overlap`
 * rows below it that are skin; never what it was painted wearing (cut.exclude:
 * a hood behind the neck belongs to the body it was cut from, not this one).
 */
export function headKeep(kit: KitRecord, head: { img: Rgba; neck: { x: number; y: number } }, skin?: TintBand): (x: number, y: number) => number {
  const below = kit.head.overlap * kit.head.scale;
  const skinMask = skin ? bandMask(head.img, { hue: skin.hue, saturation: skin.saturation, value: skin.value }) : undefined;
  const clothes = kit.cut.exclude.reduce<Mask | undefined>((m, band) => {
    const b = bandMask(head.img, band);
    return m ? or(m, b) : b;
  }, undefined);
  return (x, y) => {
    if (x < 0 || y < 0 || x >= head.img.width || y >= head.img.height) return 0;
    const i = y * head.img.width + x;
    if (clothes?.data[i]) return 0;
    if (y < head.neck.y) return 1;
    if (y > head.neck.y + below) return 0;
    return !skinMask || skinMask.data[i] ? 1 : 0;
  };
}

// -----------------------------------------------------------------------------
// Parts
// -----------------------------------------------------------------------------

/** The directions a part is drawn in: its slot's, less its own skips, among the head's */
export function partDirections(project: Project, kit: KitRecord, name: string): string[] {
  const part = kit.parts[name];
  const slot = kit.slots[part.slot];
  const head = project.asset(kit.head.asset);
  const all = slot.directions === 'all' ? head.directions : slot.directions;
  return all.filter(d => !(part.skip ?? []).includes(d) && !(part.skip ?? []).includes(head.mirror[d] ?? ''));
}

/** Where a slot's parts may be on the head, in a (drawn) direction: its masks' white, grown 6 px */
async function slotRegion(project: Project, kit: KitRecord, slotName: string, direction: string, size: { width: number; height: number }): Promise<Mask | undefined> {
  const slot = kit.slots[slotName];
  if (!slot.mask) return undefined;
  let region: Mask | undefined;
  for (const folder of [slot.mask].flat()) {
    const file = `${project.styleDir}/${folder}/${direction}.png`;
    if (!fs.existsSync(file)) continue;
    const img = await decode(file);
    if (img.width !== size.width || img.height !== size.height) throw new Error(`${folder}/${direction}.png is ${img.width}×${img.height}; the head is ${size.width}×${size.height}`);
    const white = emptyMask(img.width, img.height);
    for (let i = 0; i < white.data.length; i++) {
      const lum = (img.data[i * 4] + img.data[i * 4 + 1] + img.data[i * 4 + 2]) / 3;
      white.data[i] = img.data[i * 4 + 3] > 127 && lum > 127 ? 1 : 0;
    }
    region = region ? or(region, white) : white;
  }
  return region && dilate(region, 6);
}

/** Painted over the bare head, a part changes a share of it; this much and more means the view was redrawn, not painted over */
export const MISALIGNED = 0.7;

/** The share of the bare head's solid pixels a painting differs from it at */
export function paintingMismatch(painted: Rgba, bare: Rgba, threshold: number): number {
  let solid = 0, changed = 0;
  const t = threshold * 255;
  for (let i = 0; i < bare.width * bare.height; i++) {
    if (bare.data[i * 4 + 3] <= 127) continue;
    solid++;
    const a = painted.data[i * 4 + 3] / 255, b = bare.data[i * 4 + 3] / 255;
    let diff = Math.abs(a - b) * 255;
    for (let k = 0; k < 3; k++) diff = Math.max(diff, Math.abs(painted.data[i * 4 + k] * a - bare.data[i * 4 + k] * b));
    if (diff > t) changed++;
  }
  return solid ? changed / solid : 0;
}

/** A part's painting and the bare head in a drawn direction, as cut from */
async function paintingOf(project: Project, kit: KitRecord, name: string, direction: string): Promise<{ painted: Rgba; bare?: Rgba } | undefined> {
  const part = kit.parts[name];
  const source = kit.parts[part.borrow?.[direction] ?? name];
  const paintedFile = project.listFrameFiles(source.asset, 'raw', source.animation, direction)[0];
  if (!paintedFile) return undefined;
  const bareFile = project.listFrameFiles(kit.head.asset, 'raw', 'stand', direction)[0];
  return { painted: await decode(paintedFile), bare: bareFile ? await decode(bareFile) : undefined };
}

/** How far a part's painting in a direction is from being painted over the bare head (undefined for joint slots) */
export async function partMismatch(project: Project, kit: KitRecord, name: string, direction: string): Promise<number | undefined> {
  if (kit.slots[kit.parts[name].slot].joint) return undefined;
  const p = await paintingOf(project, kit, name, direction);
  return p?.bare && p.bare.width === p.painted.width && p.bare.height === p.painted.height ? paintingMismatch(p.painted, p.bare, kit.cut.threshold) : undefined;
}

/**
 * A part's own pixels in one drawn direction: where its painting differs from
 * the bare head, inside its slot's region, never in the excluded colours, in
 * pieces big enough, closed and filled, with a soft edge (people.py's
 * cut_part). Then the skirt: the part grown a few px over the head, in its edge
 * colours, so an anchor off by under a pixel never shows the scalp.
 */
export async function cutPart(project: Project, kit: KitRecord, name: string, direction: string): Promise<Rgba | undefined> {
  const part = kit.parts[name];
  const sourceName = part.borrow?.[direction] ?? name;
  const source = kit.parts[sourceName];
  const head = project.asset(kit.head.asset);
  const slot = kit.slots[part.slot];
  const paintedFile = project.listFrameFiles(source.asset, 'raw', source.animation, direction)[0];
  if (!paintedFile) return undefined;
  const painted = await decode(paintedFile);
  if (slot.joint) return painted;
  const bareFile = project.listFrameFiles(head.id, 'raw', 'stand', direction)[0];
  if (!bareFile) throw new Error(`${head.id} has no raw stand/${direction}: the bare head to cut parts against`);
  const bare = await decode(bareFile);
  if (bare.width !== painted.width || bare.height !== painted.height) throw new Error(`${source.asset}/${source.animation}/${direction} is ${painted.width}×${painted.height}; the head is ${bare.width}×${bare.height}`);
  const { width: w, height: h } = painted;
  const t = kit.cut.threshold * 255;
  let changed = emptyMask(w, h);
  for (let i = 0; i < w * h; i++) {
    const a = painted.data[i * 4 + 3] / 255, b = bare.data[i * 4 + 3] / 255;
    let diff = Math.abs(a - b) * 255;
    for (let k = 0; k < 3; k++) diff = Math.max(diff, Math.abs(painted.data[i * 4 + k] * a - bare.data[i * 4 + k] * b));
    changed.data[i] = diff > t ? 1 : 0;
  }
  const region = await slotRegion(project, kit, part.slot, direction, { width: w, height: h });
  if (region) changed = and(changed, region);
  for (const band of kit.cut.exclude) changed = and(changed, not(dilate(bandMask(painted, band, 127), 2)));
  changed = opening(changed, 2);
  let keep = dropBodyOutlines(keepLarge(changed, kit.cut.minArea), painted, kit.head.neck.y + kit.head.overlap * kit.head.scale);
  keep = fillHoles(closing(keep, 4));
  if (part.borrow?.[direction] && part.lowest !== undefined) {
    let top = -1, bottom = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (keep.data[y * w + x]) (top < 0 && (top = y), (bottom = y));
    if (top >= 0) {
      const cut = top + Math.floor((bottom - top) * (1 - part.lowest));
      keep.data.fill(0, 0, cut * w);
    }
  }
  const soft = blur(Float32Array.from(keep.data), w, h, 1.2);
  const out = blank(w, h);
  for (let i = 0; i < w * h; i++) {
    const a = Math.min(1, soft[i] * 1.4) * painted.data[i * 4 + 3];
    if (a < 1) continue;
    painted.data.copy(out.data, i * 4, i * 4, i * 4 + 3);
    out.data[i * 4 + 3] = Math.round(a);
  }
  return skirt(out, maskOf(bare), kit.skirt);
}

/**
 * Pieces wholly below the neck that are dark or thin: the body's outline drawn a
 * little differently in the painting, not part of a hair or a hat (hair below the
 * neck is in one piece with the rest, and coloured).
 */
function dropBodyOutlines(m: Mask, painted: Rgba, neckY: number): Mask {
  const { width: w, height: h } = m;
  const seen = new Uint8Array(w * h);
  const out = { width: w, height: h, data: new Uint8Array(m.data) };
  for (let start = 0; start < w * h; start++) {
    if (!m.data[start] || seen[start]) continue;
    const piece = [start];
    seen[start] = 1;
    let top = h, x0 = w, x1 = -1, y1 = -1, value = 0;
    for (let k = 0; k < piece.length; k++) {
      const i = piece[k];
      const x = i % w, y = (i - x) / w;
      top = Math.min(top, y), x0 = Math.min(x0, x), x1 = Math.max(x1, x), y1 = Math.max(y1, y);
      value += Math.max(painted.data[i * 4], painted.data[i * 4 + 1], painted.data[i * 4 + 2]) / 255;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j >= 0 && m.data[j] && !seen[j]) {
          seen[j] = 1;
          piece.push(j);
        }
      }
    }
    const thickness = piece.length / Math.max(x1 - x0 + 1, y1 - top + 1);
    if (top > neckY && (value / piece.length < 0.45 || thickness < 12)) for (const i of piece) out.data[i] = 0;
  }
  return out;
}

/** The part grown `n` px over the head (never past it), each new pixel its neighbour's colour */
function skirt(part: Rgba, head: Mask, n: number): Rgba {
  if (!n) return part;
  const { width: w, height: h } = part;
  const out = { width: w, height: h, data: Buffer.from(part.data) };
  for (let k = 0; k < n; k++) {
    const prev = Buffer.from(out.data);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (prev[i * 4 + 3] > 127 || !head.data[i]) continue;
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
          if (j < 0 || prev[j * 4 + 3] <= 127) continue;
          prev.copy(out.data, i * 4, j * 4, j * 4 + 3);
          out.data[i * 4 + 3] = 255;
          break;
        }
      }
    }
  }
  return out;
}

/**
 * Cut parts (all, or some) into the kit's own frames: raw/ and frames/ at
 * <part>/<direction>, flipped directions flipped, one frame each.
 */
export async function cutKitParts(project: Project, kitId: string, only?: string[]): Promise<{ cut: string[]; notes: string[] }> {
  const { asset, kit } = kitOf(project, kitId);
  const notes: string[] = [];
  const cut: string[] = [];
  for (const name of only ?? Object.keys(kit.parts)) {
    if (!kit.parts[name]) continue;
    const dirs = partDirections(project, kit, name).filter(d => !(d in asset.mirror));
    const made: string[] = [];
    for (const d of asset.directions) {
      for (const store of ['raw', 'frames'] as const) project.removeFrames(kitId, store, name, d);
    }
    for (const d of dirs) {
      const mismatch = await partMismatch(project, kit, name, d);
      if (mismatch !== undefined && mismatch >= MISALIGNED) {
        notes.push(`${name}/${d}: its painting differs from the bare head over ${Math.round(mismatch * 100)}% of it, so it was redrawn rather than painted over the head, and the cut takes more than the part (the face, outlines). Redraw it with kit_part_add.`);
      }
      const img = await cutPart(project, kit, name, d);
      if (!img || !countMask(maskOf(img))) {
        notes.push(`${name}/${d}: nothing painted there`);
        continue;
      }
      const png = await encode(img);
      project.writeFrames(kitId, 'raw', name, d, [png]);
      project.writeFrames(kitId, 'frames', name, d, [png]);
      made.push(d);
    }
    if (!made.length) continue;
    project.replaceAsset(kitId, a => void (a.animations[name] = { frames: 1, fps: 1, mode: 'repeat' }), 'kit_cut');
    // flipped directions flipped across the whole canvas, as the bare head is (headImage), so they agree to the pixel
    const wanted = new Set(partDirections(project, kit, name));
    for (const [target, source] of Object.entries(asset.mirror)) {
      if (!wanted.has(target) || !made.includes(source)) continue;
      const f = project.listFrameFiles(kitId, 'frames', name, source)[0];
      const png = await encode(flipHorizontal(await decode(f)));
      for (const store of ['raw', 'frames'] as const) project.writeFrames(kitId, store, name, target, [png]);
    }
    cut.push(name);
  }
  if (cut.length) project.record({ assetId: kitId, op: 'kit_cut', note: cut.join(', ') });
  return { cut, notes };
}

// -----------------------------------------------------------------------------
// Villagers: a body and a part per slot, drawn together
// -----------------------------------------------------------------------------

export type Villager = { body: string; parts: string[] };

/** A part's z in a direction: its own, else its slot's, else the slot's default */
export function zOf(kit: KitRecord, name: string, direction: string): number {
  const part = kit.parts[name];
  const slot = kit.slots[part.slot];
  return part.z?.[direction] ?? part.z?.default ?? slot.z[direction] ?? slot.z.default;
}

/** A seeded random number generator (mulberry32), so a sweep can be repeated */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random villager: a body, and in each slot a part (or none), never two a rule excludes; under a hat, the underHat parts */
export function roll(kit: KitRecord, random: () => number): Villager {
  const body = kit.bodies[Math.floor(random() * kit.bodies.length)];
  const parts: string[] = [];
  for (const [slotName, slot] of Object.entries(kit.slots)) {
    if (random() > (slot.chance ?? 0.6)) continue;
    const options = Object.keys(kit.parts).filter(p => kit.parts[p].slot === slotName && !Object.values(kit.rules.underHat).includes(p));
    const allowed = options.filter(p => !kit.rules.excludes.some(group => group.includes(p) && group.some(q => q !== p && parts.includes(q))));
    if (allowed.length) parts.push(allowed[Math.floor(random() * allowed.length)]);
  }
  return { body, parts: withUnderHat(kit, parts) };
}

/** Parts swapped for their underHat versions when a part that clips their slot is there */
export function withUnderHat(kit: KitRecord, parts: string[]): string[] {
  const clipping = new Set(parts.flatMap(p => kit.slots[kit.parts[p].slot].clips ?? []));
  return parts.map(p => (clipping.has(kit.parts[p].slot) && kit.rules.underHat[p] ? kit.rules.underHat[p] : p));
}

/** A part's lowest opaque row per column (its brim), or -1: what it clips is removed above it */
function brimOf(img: Rgba): Int32Array {
  const brim = new Int32Array(img.width).fill(-1);
  for (let x = 0; x < img.width; x++) for (let y = img.height - 1; y >= 0; y--) if (img.data[(y * img.width + x) * 4 + 3] > 127) {
    brim[x] = y;
    break;
  }
  return brim;
}

/** The kit's cut frame for a part in a direction */
async function partImage(project: Project, kitId: string, name: string, direction: string): Promise<Rgba | undefined> {
  const file = project.listFrameFiles(kitId, 'frames', name, direction)[0];
  return file ? decode(file) : undefined;
}

/**
 * A villager on one body frame: parts below zero, the body (its head locked),
 * then parts above, each at the head's anchor (or its joint), clipped parts
 * removed above the brim of what clips them.
 */
export async function compositeVillager(project: Project, kitId: string, v: Villager, animation: string, direction: string, frame: number): Promise<Rgba | undefined> {
  const { asset, kit } = kitOf(project, kitId);
  const body = project.asset(v.body);
  const bodyFile = project.listFrameFiles(v.body, 'frames', animation, direction)[frame];
  if (!bodyFile) return undefined;
  const base = await decode(bodyFile);
  const anchor = anchorsFor(project, kit, v.body, animation, direction)?.[frame];
  const out = blank(base.width, base.height);
  const parts = withUnderHat(kit, v.parts).filter(p => kit.parts[p] && partDirections(project, kit, p).includes(direction));
  const images = new Map<string, Rgba>();
  for (const p of parts) {
    const img = await partImage(project, kitId, p, direction);
    if (img) images.set(p, img);
  }
  // clipping, in the head's px
  for (const p of parts) {
    const clips = kit.slots[kit.parts[p].slot].clips ?? [];
    const brim = images.has(p) ? brimOf(images.get(p)!) : undefined;
    if (!brim) continue;
    for (const q of parts.filter(q => clips.includes(kit.parts[q].slot))) {
      const img = images.get(q);
      if (!img) continue;
      const copy = { ...img, data: Buffer.from(img.data) };
      for (let x = 0; x < copy.width; x++) for (let y = 0; y < Math.max(0, brim[x]); y++) copy.data[(y * copy.width + x) * 4 + 3] = 0;
      images.set(q, copy);
    }
  }
  const order = [...parts].sort((a, b) => zOf(kit, a, direction) - zOf(kit, b, direction));
  const neck = { x: asset.pivot.x, y: asset.pivot.y };
  const place = (p: string): Placement | undefined => {
    const joint = kit.slots[kit.parts[p].slot].joint;
    if (joint) {
      const source = body.mirror[direction];
      const own = kit.joints[joint]?.[v.body]?.[animation]?.[direction]?.[frame];
      const mirrored = source ? kit.joints[joint]?.[v.body]?.[animation]?.[source]?.[frame] : undefined;
      const at = own ?? (mirrored && { x: mirrorX(body.pivot.x, mirrored.x), y: mirrored.y });
      return at ? { from: neck, to: at, scale: 1 / kit.head.scale, rotation: 0 } : undefined;
    }
    if (!anchor) return undefined;
    // a part's offset moves it on the head (mirrored in a flipped direction)
    const off = kit.parts[p].offset;
    const flip = !!asset.mirror[direction];
    return headPlacement(kit, v.body, anchor, off ? { x: neck.x - (flip ? -off.x : off.x), y: neck.y - off.y } : neck);
  };
  const draw = (p: string) => {
    const img = images.get(p);
    const at = place(p);
    if (img && at) drawPlaced(out, img, at);
  };
  for (const p of order.filter(p => zOf(kit, p, direction) < 0)) draw(p);
  drawPlaced(out, base, { from: { x: 0, y: 0 }, to: { x: 0, y: 0 }, scale: 1, rotation: 0 });
  for (const p of order.filter(p => zOf(kit, p, direction) >= 0)) draw(p);
  return out;
}

// -----------------------------------------------------------------------------
// The sweep
// -----------------------------------------------------------------------------

/** Scalp pixels (in runs) round one part on one frame that count as a gap: a pixel off along a hairline is dozens */
export const SCALP_PX = 15;

export type SweepIssue = { kind: 'scalp' | 'region' | 'z' | 'jump' | 'missing'; where: string; parts: string[]; message: string; rect?: { x: number; y: number; width: number; height: number } };

export type SweepResult = { count: number; frames: number; failed: number; issues: SweepIssue[]; checked: number };

/**
 * `count` random villagers (seeded) over every frame of the animations and
 * directions asked for, checking each pair of a body frame and a part only once:
 *
 * - scalp: skin showing just outside a hair or hat part where the bare head with
 *   that part wouldn't show skin (the drawn head and the part disagree);
 * - region: a part's pixels outside its slot's masks;
 * - z: a part that clips another drawn under it in some direction;
 * - jump: an anchor moving more than 2.5 typical steps (or 6% in size) between frames;
 * - missing: a frame with no anchor.
 */
export async function sweepKit(project: Project, kitId: string, opts: { count?: number; seed?: number; animations?: string[]; directions?: string[]; bodies?: string[] } = {}): Promise<SweepResult> {
  const { asset, kit } = kitOf(project, kitId);
  const count = opts.count ?? 100;
  const random = rng(opts.seed ?? 1);
  const villagers = Array.from({ length: count }, () => roll(kit, random)).filter(v => !opts.bodies || opts.bodies.includes(v.body));
  const issues: SweepIssue[] = [];
  const failing = new Set<number>();
  const known = new Map<string, SweepIssue[]>();
  let checked = 0;
  let frames = 0;
  const skin = kit.tints.skin;

  // static: regions and z
  const regionIssue = new Map<string, SweepIssue | undefined>();
  for (const name of Object.keys(kit.parts)) {
    for (const d of partDirections(project, kit, name).filter(x => !(x in asset.mirror))) {
      const img = await partImage(project, kitId, name, d);
      const mismatch = await partMismatch(project, kit, name, d);
      if (img && mismatch !== undefined && mismatch >= MISALIGNED) {
        const issue: SweepIssue = { kind: 'region', where: `${kitId}/${name}/${d}`, parts: [name], message: `${name} facing ${d} was redrawn rather than painted over the bare head (it differs over ${Math.round(mismatch * 100)}% of it), so its cut carries the face or outlines: redraw it with kit_part_add` };
        regionIssue.set(`${name}/${d}`, issue);
        issues.push(issue);
        continue;
      }
      const region = img && (await slotRegion(project, kit, kit.parts[name].slot, d, img));
      if (!img || !region) continue;
      const outside = countMask(and(maskOf(img), not(dilate(region, kit.skirt + 2))));
      if (outside > kit.cut.minArea / 4) {
        const issue: SweepIssue = { kind: 'region', where: `${kitId}/${name}/${d}`, parts: [name], message: `${outside} px of ${name} lie outside the ${kit.parts[name].slot} slot's masks facing ${d}` };
        regionIssue.set(`${name}/${d}`, issue);
        issues.push(issue);
      }
    }
  }
  const zIssues = new Map<string, SweepIssue>();
  for (const [slotName, slot] of Object.entries(kit.slots)) {
    for (const clipped of slot.clips ?? []) {
      for (const a of Object.keys(kit.parts).filter(p => kit.parts[p].slot === slotName)) {
        for (const b of Object.keys(kit.parts).filter(p => kit.parts[p].slot === clipped)) {
          for (const d of asset.directions) {
            if (zOf(kit, a, d) <= zOf(kit, b, d)) {
              const issue: SweepIssue = { kind: 'z', where: `${kitId}/${d}`, parts: [a, b], message: `${a} clips ${b} but is drawn under it facing ${d} (z ${zOf(kit, a, d)} ≤ ${zOf(kit, b, d)})` };
              zIssues.set(`${a}+${b}`, issue);
              issues.push(issue);
              break;
            }
          }
        }
      }
    }
  }

  // anchors that jump
  for (const bodyId of opts.bodies ?? kit.bodies) {
    for (const [animation, dirs] of Object.entries(kit.anchors[bodyId] ?? {})) {
      if (opts.animations && !opts.animations.includes(animation)) continue;
      for (const [d, list] of Object.entries(dirs)) {
        if (list.length < 3) continue;
        const loop = project.asset(bodyId).animations[animation]?.mode === 'repeat';
        const steps = list.map((a, i) => (i ? Math.hypot(a.x - list[i - 1].x, a.y - list[i - 1].y) : 0)).slice(1);
        const typical = [...steps].sort((x, y) => x - y)[Math.floor(steps.length / 2)] || 1;
        const pairs = list.map((a, i) => [i ? i - 1 : loop ? list.length - 1 : -1, i] as const).filter(([p]) => p >= 0);
        for (const [p, i] of pairs) {
          const move = Math.hypot(list[i].x - list[p].x, list[i].y - list[p].y);
          const grow = Math.abs(list[i].scale / list[p].scale - 1);
          if (move > Math.max(3, typical * 2.5) || grow > 0.06) {
            issues.push({ kind: 'jump', where: `${bodyId}/${animation}/${d}/${i + 1}`, parts: [], message: `the head anchor jumps ${Math.round(move * 10) / 10} px${grow > 0.06 ? ` and ${Math.round(grow * 100)}% in size` : ''} from frame ${p + 1} (a typical step is ${Math.round(typical * 10) / 10} px)` });
          }
        }
      }
    }
  }

  // each body frame against each part it's drawn with
  const bareHeads = new Map<string, Awaited<ReturnType<typeof headImage>>>();
  const keeps = new Map<string, (x: number, y: number) => number>();
  const partCache = new Map<string, Rgba | undefined>();
  const decoded = new Map<string, Rgba>();
  const frameOf = async (file: string) => {
    if (!decoded.has(file)) {
      if (decoded.size > 400) decoded.clear();
      decoded.set(file, await decode(file));
    }
    return decoded.get(file)!;
  };
  const neck = { x: asset.pivot.x, y: asset.pivot.y };
  for (const [vi, v] of villagers.entries()) {
    const body = project.asset(v.body);
    const animations = (opts.animations ?? Object.keys(project.framesOnDisk(v.body, 'frames'))).filter(a => !body.animations[a]?.derived);
    const parts = withUnderHat(kit, v.parts);
    for (const p of parts) for (const d of partDirections(project, kit, p)) if (regionIssue.get(`${p}/${asset.mirror[d] ?? d}`)) failing.add(vi);
    for (const [a, b] of parts.flatMap(a => parts.map(b => [a, b] as const))) if (zIssues.has(`${a}+${b}`)) failing.add(vi);
    for (const animation of animations) {
      for (const d of opts.directions ?? body.directions) {
        const files = project.listFrameFiles(v.body, 'frames', animation, d);
        const anchors = anchorsFor(project, kit, v.body, animation, d);
        for (let i = 0; i < files.length; i++) {
          frames++;
          const anchor = anchors?.[i];
          if (!anchor) {
            const key = `missing:${v.body}/${animation}/${d}`;
            if (!known.has(key)) {
              const issue: SweepIssue = { kind: 'missing', where: `${v.body}/${animation}/${d}`, parts: [], message: `no head anchors: kit_update { track: true }` };
              known.set(key, [issue]);
              issues.push(issue);
            }
            failing.add(vi);
            break;
          }
          if (!skin) continue;
          for (const p of parts.filter(p => !kit.slots[kit.parts[p].slot].joint && partDirections(project, kit, p).includes(d))) {
            const key = `${v.body}/${animation}/${d}/${i}/${p}`;
            if (!known.has(key)) {
              checked++;
              if (!bareHeads.has(d)) {
                const b = await headImage(project, kit, d);
                bareHeads.set(d, b);
                if (b) keeps.set(d, headKeep(kit, b, skin));
              }
              const bare = bareHeads.get(d);
              const pk = `${p}/${d}`;
              if (!partCache.has(pk)) partCache.set(pk, await partImage(project, kitId, p, d));
              const img = partCache.get(pk);
              const found: SweepIssue[] = [];
              if (bare && img) {
                const frame = await frameOf(files[i]);
                const at = headPlacement(kit, v.body, anchor, neck);
                const gap = scalpGap(frame, img, bare, at, skin, keeps.get(d)!);
                if (gap.count > SCALP_PX) {
                  found.push({ kind: 'scalp', where: `${v.body}/${animation}/${d}/${i + 1}`, parts: [p], message: `${gap.count} px of scalp show round ${p}`, rect: gap.rect });
                }
              }
              known.set(key, found);
              issues.push(...found);
            }
            if (known.get(key)!.length) failing.add(vi);
          }
        }
      }
    }
  }
  const result: SweepResult = { count: villagers.length, frames, failed: failing.size, issues, checked };
  project.replaceAsset(
    kitId,
    a =>
      void (a.kit!.sweep = {
        at: new Date().toISOString(),
        count: villagers.length,
        frames,
        issues: issues.slice(0, 200).map(i => ({ kind: i.kind, where: i.where, parts: i.parts, message: i.message })),
      }),
    'kit_sweep'
  );
  return result;
}

/**
 * Skin showing in a thin band just outside a part, where the bare head drawn
 * with the same part at the same place shows none: the drawn head and the part
 * disagree there.
 */
function scalpGap(frame: Rgba, part: Rgba, bare: { img: Rgba; neck: { x: number; y: number } }, at: Placement, skin: TintBand, keep: (x: number, y: number) => number) {
  const w = frame.width, h = frame.height;
  const placedPart = blank(w, h);
  drawPlaced(placedPart, part, at);
  // outside any of the part, soft edge included: there the reference blends it over the skin
  const partMask = maskOf(placedPart, 8);
  const band = and(dilate(partMask, 2), not(partMask));
  // only on the head: the bare head may be a whole figure (head-base is the visitor, at 3×)
  const reference = blank(w, h);
  drawPlaced(reference, bare.img, at, keep);
  const onHead = maskOf(reference);
  drawPlaced(reference, part, at);
  const s = { hue: skin.hue, saturation: skin.saturation, value: skin.value };
  const frameSkin = bandMask(frame, s);
  const refSkin = bandMask(reference, s);
  // scattered single pixels are re-sampling at the edge; a gap shows as a run of them
  const gap = emptyMask(w, h);
  for (let i = 0; i < w * h; i++) gap.data[i] = band.data[i] && onHead.data[i] && frameSkin.data[i] && !refSkin.data[i] ? 1 : 0;
  const runs = keepLarge(dilate(gap, 1), 20);
  let count = 0, x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0; i < w * h; i++) {
    if (!gap.data[i] || !runs.data[i]) continue;
    count++;
    const x = i % w, y = (i - x) / w;
    x0 = Math.min(x0, x), y0 = Math.min(y0, y), x1 = Math.max(x1, x), y1 = Math.max(y1, y);
  }
  return { count, rect: count ? { x: x0 - 1, y: y0 - 1, width: x1 - x0 + 3, height: y1 - y0 + 3 } : undefined };
}

/** A part's thumbnail source, for the web app: the kit's frame in its first direction */
export function partThumb(project: Project, kitId: string, name: string): string | undefined {
  const { asset } = kitOf(project, kitId);
  for (const d of [asset.defaultDirection ?? 's', ...asset.directions]) {
    const f = project.listFrameFiles(kitId, 'frames', name, d)[0];
    if (f) return f;
  }
  return undefined;
}

export type { KitPart };

// -----------------------------------------------------------------------------
// Export: the `<kit>-kit` item KitSprite reads
// -----------------------------------------------------------------------------

/**
 * What a game needs to draw villagers, beside the bodies' sprites and the parts'
 * atlas: each part's image per direction, its z there, its tint layers; the
 * slots' rules; the head's scale and axis (a body's `head` and `head-axis`
 * attachment points give the head's place, size and tilt per frame); joints
 * for held slots (attachment points of their own).
 */
export function kitExport(project: Project, kitId: string, imageName: (part: string, direction: string) => string, layerName: (layer: string, part: string, direction: string) => string) {
  const { asset, kit } = kitOf(project, kitId);
  const parts: Record<string, unknown> = {};
  for (const [name, part] of Object.entries(kit.parts)) {
    const dirs = asset.directions.filter(d => project.listFrameFiles(kitId, 'frames', name, d).length);
    if (!dirs.length) continue;
    const tints = [kit.slots[part.slot].tint ?? []].flat().filter(t => kit.tints[t]);
    parts[name] = {
      slot: part.slot,
      directions: dirs,
      z: Object.fromEntries(dirs.map(d => [d, zOf(kit, name, d)])),
      ...(part.offset ? { offset: Object.fromEntries(dirs.map(d => [d, { x: asset.mirror[d] ? -part.offset!.x : part.offset!.x, y: part.offset!.y }])) } : {}),
      images: Object.fromEntries(dirs.map(d => [d, imageName(name, d)])),
      ...(tints.length ? { tints: Object.fromEntries(tints.map(t => [t, Object.fromEntries(dirs.map(d => [d, layerName(`tint-${t}`, name, d)]))])) } : {}),
    };
  }
  return {
    version: 1,
    type: 'atelier-kit',
    /** the parts' frames: their size, and where their origin (the neck, rounded) is; `neck` is the exact neck from there */
    size: { x: asset.canvas.width, y: asset.canvas.height },
    origin: { x: asset.pivot.x, y: asset.pivot.y },
    head: { scale: kit.head.scale, axis: HEAD_AXIS, point: 'head', axisPoint: 'head-axis', neck: { x: Math.round((kit.head.neck.x - asset.pivot.x) * 100) / 100, y: Math.round((kit.head.neck.y - asset.pivot.y) * 100) / 100 } },
    bodies: Object.fromEntries(kit.bodies.map(b => [b, { sprite: `${b}-sprite`, locked: kit.lock[b] !== false, tints: kit.bodyTints[b] ?? [] }])),
    slots: Object.fromEntries(Object.entries(kit.slots).map(([n, s]) => [n, { z: s.z, clips: s.clips ?? [], joint: s.joint ?? null, chance: s.chance ?? 0.6 }])),
    parts,
    rules: kit.rules,
    tints: Object.keys(kit.tints),
  };
}

// -----------------------------------------------------------------------------
// Add part (paid)
// -----------------------------------------------------------------------------

export type AddPartOptions = {
  kitId: string;
  slot: string;
  /** the part's name (and its animation in the parts asset) */
  name: string;
  /** what to paint: "a red baseball cap worn backwards" */
  description: string;
  /** the asset the paintings go in (default: the one the slot's other parts are in, else the head's) */
  asset?: string;
  /** drawn directions (default: the slot's, less flips) */
  directions?: string[];
  provider?: import('./env.js').ProviderName;
  timeoutSec?: number;
};

/**
 * A new part: the bare head copied into the parts asset in each direction, then
 * a masked edit there through the slot's masks (white = where it may paint,
 * so the rest of the head stays as it was and the cut is clean), then the cut
 * against the bare head. Paid: one edit per drawn direction. When an edit is
 * still running, the part is added and cut once job_wait has collected it
 * (kit_update { recut: true }).
 */
export async function addKitPart(project: Project, providers: import('../providers/registry.js').Providers, opts: AddPartOptions) {
  const { asset: kitAsset, kit } = kitOf(project, opts.kitId);
  const slot = kit.slots[opts.slot];
  if (!slot) throw new Error(`No slot "${opts.slot}" (slots: ${Object.keys(kit.slots).join(', ')})`);
  if (slot.joint) throw new Error(`"${opts.slot}" follows the ${slot.joint} joint: draw the item as an asset, then add it as a part with kit_update { parts }`);
  if (!slot.mask) throw new Error(`"${opts.slot}" has no masks, so an edit could repaint the whole head: give the slot a mask folder first`);
  if (kit.parts[opts.name]) throw new Error(`The kit already has a part "${opts.name}"`);
  const head = project.asset(kit.head.asset);
  const target = opts.asset ?? Object.values(kit.parts).find(p => p.slot === opts.slot)?.asset ?? Object.values(kit.parts)[0]?.asset ?? head.id;
  const parts = project.asset(target);
  if (parts.canvas.width !== head.canvas.width || parts.canvas.height !== head.canvas.height) throw new Error(`${target} is ${parts.canvas.width}×${parts.canvas.height}; the head is ${head.canvas.width}×${head.canvas.height}`);
  const all = slot.directions === 'all' ? head.directions : slot.directions;
  const dirs = (opts.directions ?? all).filter(d => !(d in parts.mirror));
  const { editImage } = await import('./generate.js');
  const { ensureAnimation, mergeResults } = await import('./pipeline.js');
  const results = [];
  const notes: string[] = [];
  ensureAnimation(project, target, opts.name, 1);
  for (const d of dirs) {
    const bare = project.listFrameFiles(head.id, 'raw', 'stand', d)[0];
    if (!bare) {
      notes.push(`${d}: no bare head`);
      continue;
    }
    const region = await slotRegion(project, kit, opts.slot, d, head.canvas);
    if (!region) {
      notes.push(`${d}: the slot has no mask for this direction`);
      continue;
    }
    project.writeFrames(target, 'raw', opts.name, d, [fs.readFileSync(bare)]);
    const mask = blank(head.canvas.width, head.canvas.height);
    for (let i = 0; i < region.data.length; i++) {
      const v = region.data[i] ? 255 : 0;
      mask.data[i * 4] = mask.data[i * 4 + 1] = mask.data[i * 4 + 2] = v;
      mask.data[i * 4 + 3] = 255;
    }
    const maskFile = `${project.masksDir(target)}/${opts.name}-${d}.png`;
    fs.mkdirSync(project.masksDir(target), { recursive: true });
    fs.writeFileSync(maskFile, await encode(mask));
    results.push(
      await editImage(project, providers, {
        assetId: target,
        animation: opts.name,
        direction: d,
        prompt: `${opts.description}, painted onto this bald head in the same style, line work and lighting. Change only the masked area (the ${opts.slot}); keep the face, the head's shape and its outline exactly as they are.`,
        mask: project.rel(maskFile),
        provider: opts.provider,
        timeoutSec: opts.timeoutSec ?? 300,
      })
    );
  }
  const result = mergeResults(target, results);
  await updateKit(project, kitAsset.id, { parts: { [opts.name]: { slot: opts.slot, asset: target, animation: opts.name } } });
  if (result.pending.length) notes.push(`${result.pending.length} edit(s) still running: job_wait collects them, then kit_update { id: "${kitAsset.id}", recut: true } cuts the part`);
  return { result, notes, asset: target, directions: dirs };
}

// -----------------------------------------------------------------------------
// Sheets: the parts, random villagers, what the sweep found
// -----------------------------------------------------------------------------

/** Every part (a row) in every direction (a column), small */
export async function kitPartsSheet(project: Project, kitId: string, only?: string[]): Promise<Buffer> {
  const { asset, kit } = kitOf(project, kitId);
  const { contactSheet } = await import('../image/sheet.js');
  const { fitWithin } = await import('../image/raw.js');
  const empty = await encode(blank(8, 8));
  const rows = [];
  for (const name of only ?? Object.keys(kit.parts)) {
    const frames: Buffer[] = [];
    for (const d of asset.directions) {
      const f = project.listFrameFiles(kitId, 'frames', name, d)[0];
      frames.push(f ? await fitWithin(fs.readFileSync(f), 120) : empty);
    }
    rows.push({ label: name, note: kit.parts[name].slot, frames, captions: asset.directions });
  }
  return contactSheet(rows, { maxWidth: 1400, smooth: true, title: `${kitId}: parts` });
}

/** Random villagers (seeded) on one animation, a few frames in each direction */
export async function villagerSheet(project: Project, kitId: string, opts: { count?: number; seed?: number; animation?: string; frames?: number[]; directions?: string[] } = {}): Promise<Buffer> {
  const { kit } = kitOf(project, kitId);
  const { contactSheet } = await import('../image/sheet.js');
  const random = rng(opts.seed ?? 1);
  const rows = [];
  for (let n = 0; n < (opts.count ?? 4); n++) {
    const v = roll(kit, random);
    const body = project.asset(v.body);
    const animation = opts.animation ?? (body.animations.walk ? 'walk' : 'stand');
    const frames: Buffer[] = [];
    const captions: string[] = [];
    for (const d of opts.directions ?? body.directions) {
      for (const f of opts.frames ?? [0]) {
        const img = await compositeVillager(project, kitId, v, animation, d, f);
        if (!img) continue;
        frames.push(await encode(img));
        captions.push(`${d} ${f + 1}`);
      }
    }
    rows.push({ label: v.body, note: v.parts.join(' ') || 'bald', frames, captions });
  }
  return contactSheet(rows, { maxWidth: 1600, smooth: true, title: `${kitId}: random villagers` });
}

/** The first frames the sweep flagged, each a villager with the issue boxed and numbered */
export async function sweepSheet(project: Project, kitId: string, issues: SweepIssue[], limit = 8): Promise<Buffer | undefined> {
  const { drawAnnotations } = await import('../image/annotate.js');
  const { contactSheet } = await import('../image/sheet.js');
  const picks = issues.filter(i => i.kind === 'scalp' && i.rect).slice(0, limit);
  if (!picks.length) return undefined;
  const frames: Buffer[] = [];
  const captions: string[] = [];
  for (const [n, i] of picks.entries()) {
    const [body, animation, direction, frame] = i.where.split('/');
    const img = await compositeVillager(project, kitId, { body, parts: i.parts }, animation, direction, Number(frame) - 1);
    if (!img) continue;
    frames.push(await drawAnnotations(await encode(img), [{ id: n + 1, type: 'box', at: `${animation}/${direction}/${frame}`, rect: i.rect!, note: i.message }], { smooth: true }));
    captions.push(`${n + 1}. ${i.where}`);
  }
  return contactSheet([{ label: 'scalp showing', frames, captions }], { maxWidth: 1600, smooth: true });
}

/** Track anchors, then normalise the bodies so the head lock applies: after a body's frames change */
export async function trackAndLock(project: Project, kitId: string, bodies?: string[]) {
  const tracked = await trackAnchors(project, kitId, { bodies });
  const { kit } = kitOf(project, kitId);
  const { normaliseAsset } = await import('./ops.js');
  const locked: string[] = [];
  const warnings: string[] = [...tracked.notes];
  for (const b of bodies ?? kit.bodies) {
    if (!Object.keys(project.framesOnDisk(b, 'raw')).length) continue;
    const res = await normaliseAsset(project, { assetId: b });
    warnings.push(...res.flatMap(r => r.effects ?? []).filter(w => /anchors|lock/i.test(w)));
    if (kit.lock[b] !== false) locked.push(b);
  }
  const lines = Object.entries(tracked.bodies).map(
    ([b, st]) => `${b}: ${st.frames} frames (${st.rig} seeded by the rig, ${st.search} searched)${st.worst ? `; worst match ${st.worst.where} (${st.worst.cost})` : ''}`
  );
  return { lines, locked, warnings };
}

/**
 * Whether each body's anchors cover its frames: animations with no anchors, or
 * a different number of frames than anchors (the frames were redrawn since).
 */
export function anchorGaps(project: Project, kitId: string): { body: string; animation: string; direction: string; frames: number; anchors: number }[] {
  const { kit } = kitOf(project, kitId);
  const out = [];
  for (const b of kit.bodies) {
    if (!project.hasAsset(b)) continue;
    const body = project.asset(b);
    const onDisk = project.framesOnDisk(b, 'unlocked');
    const frames = Object.keys(onDisk).length ? onDisk : project.framesOnDisk(b, 'frames');
    for (const [animation, dirs] of Object.entries(frames)) {
      if (body.animations[animation]?.derived) continue;
      for (const [direction, files] of Object.entries(dirs)) {
        if (direction in body.mirror) continue;
        const n = kit.anchors[b]?.[animation]?.[direction]?.length ?? 0;
        if (n !== files.length) out.push({ body: b, animation, direction, frames: files.length, anchors: n });
      }
    }
  }
  return out;
}
