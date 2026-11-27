import sharp, { type OverlayOptions } from 'sharp';
import type { RigJoint } from '../core/schema.js';

/** Which joints are joined when a skeleton is drawn; left is blue and right orange, as in pose tools */
const CENTRE = '#2fbf71';
const LEFT = '#2f8fff';
const RIGHT = '#ff7a2f';

const limbs = (side: 'LEFT' | 'RIGHT'): [string, string][] => [
  ['NECK', `${side} SHOULDER`],
  [`${side} SHOULDER`, `${side} ELBOW`],
  [`${side} ELBOW`, `${side} ARM`],
  [`${side} HIP`, `${side} KNEE`],
  [`${side} KNEE`, `${side} LEG`],
];

const colourOf = (label: string) => (/\bLEFT\b/.test(label) ? LEFT : /\bRIGHT\b/.test(label) ? RIGHT : CENTRE);

/** A quadruped's lines (Phase 18): its back, neck and head, tail, and four legs */
const QUADRUPED_LINES: [string, string][] = [
  ['HIPS', 'WITHERS'],
  ['WITHERS', 'HEAD'],
  ['HEAD', 'NOSE'],
  ['HIPS', 'TAIL TIP'],
  ...(['LEFT', 'RIGHT'] as const).flatMap(s => [
    ['WITHERS', `FRONT ${s} SHOULDER`],
    [`FRONT ${s} SHOULDER`, `FRONT ${s} KNEE`],
    [`FRONT ${s} KNEE`, `FRONT ${s} PAW`],
    ['HIPS', `HIND ${s} HIP`],
    [`HIND ${s} HIP`, `HIND ${s} KNEE`],
    [`HIND ${s} KNEE`, `HIND ${s} PAW`],
  ] as [string, string][]),
];

function skeletonSvg(joints: Record<string, RigJoint>, width: number, height: number, scale: number, offset: number): string {
  const px = (v: number) => (v + offset) * scale;
  const stroke = Math.max(1.5, scale * 0.6);
  const dot = stroke * 1.2;
  const segment = (a: RigJoint, b: RigJoint, colour: string) =>
    `<line x1="${px(a.x)}" y1="${px(a.y)}" x2="${px(b.x)}" y2="${px(b.y)}" stroke="${colour}" stroke-width="${stroke}" stroke-linecap="round"/>`;

  let body = '';
  for (const side of ['LEFT', 'RIGHT'] as const) {
    for (const [a, b] of limbs(side)) {
      if (joints[a] && joints[b]) body += segment(joints[a], joints[b], side === 'LEFT' ? LEFT : RIGHT);
    }
  }
  const hips = [joints['LEFT HIP'], joints['RIGHT HIP']];
  if (joints.NECK && hips[0] && hips[1]) {
    const middle = { x: (hips[0].x + hips[1].x) / 2, y: (hips[0].y + hips[1].y) / 2 };
    body += segment(joints.NECK, middle, CENTRE) + segment(hips[0], hips[1], CENTRE);
  }
  if (joints.NECK && joints.NOSE) body += segment(joints.NECK, joints.NOSE, CENTRE);
  // far lines first, so the near legs are drawn over them
  const lines = QUADRUPED_LINES.filter(([a, b]) => joints[a] && joints[b]).sort(([a1, b1], [a2, b2]) => (joints[a1].z ?? 1) + (joints[b1].z ?? 1) - ((joints[a2].z ?? 1) + (joints[b2].z ?? 1)));
  for (const [a, b] of lines) body += segment(joints[a], joints[b], colourOf(`${a} ${b}`.includes('LEFT') ? 'LEFT' : `${a} ${b}`.includes('RIGHT') ? 'RIGHT' : ''));
  for (const [label, j] of Object.entries(joints)) {
    body += `<circle cx="${px(j.x)}" cy="${px(j.y)}" r="${dot}" fill="${colourOf(label)}"/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}">${body}</svg>`;
}

/** A scale that makes a frame of this height readable */
export const guideScale = (height: number) => Math.max(1, Math.min(6, Math.ceil(160 / height)));

/**
 * A skeleton drawn at `scale`, over an image of the frame when given (`dim`
 * fades it, so the lines stand out), or alone on transparency. `offset` moves
 * the joints into a frame with a margin around it.
 */
export async function drawSkeleton(
  joints: Record<string, RigJoint>,
  size: { width: number; height: number },
  opts: { over?: Buffer; scale?: number; dim?: number; offset?: number; smooth?: boolean } = {}
): Promise<Buffer> {
  const scale = opts.scale ?? guideScale(size.height);
  const svg = Buffer.from(skeletonSvg(joints, size.width, size.height, scale, opts.offset ?? 0));
  const width = size.width * scale;
  const height = size.height * scale;
  const layers: OverlayOptions[] = [];
  if (opts.over) {
    let frame = sharp(opts.over).ensureAlpha().resize(width, height, { kernel: opts.smooth ? 'lanczos3' : 'nearest' });
    if (opts.dim !== undefined) {
      const { data, info } = await frame.raw().toBuffer({ resolveWithObject: true });
      for (let i = 3; i < data.length; i += 4) data[i] = Math.round(data[i] * opts.dim);
      frame = sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } });
    }
    layers.push({ input: await frame.png().toBuffer() });
  }
  layers.push({ input: svg });
  return sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(layers)
    .png()
    .toBuffer();
}
