
export const MARK_COLOUR = '#ff3b30';
/** [tool, label, tip, key]: beside the viewer's V/H/Z */
export const MARK_TOOLS = [
  ['pin', 'Pin', 'Click to pin a note on a spot (P)', 'p'],
  ['box', 'Box', 'Drag a box round an area (R)', 'r'],
  ['stroke', 'Arrow', 'Drag a line, with an arrowhead if ticked (D)', 'd'],
  ['mask', 'Mask', 'Paint what Claude may change, on a raw frame (M). Alt or E erases.', 'm'],
  ['paint', 'Paint', 'Paint roughly what you want, on a raw frame (B). Alt or E erases.', 'b'],
  ['pick', 'Pick', 'Pick a paint colour from the frame (I)', 'i'],
];
export const NOTE_TOOLS = ['pin', 'box', 'stroke'];
export const LAYER_TOOLS = ['mask', 'paint'];

export const emptyMarkup = () => ({ stage: undefined, annotations: [], mask: null, paint: null, changed: { annotations: false, mask: false, paint: false } });
export const nextMarkId = list => list.reduce((m, a) => Math.max(m, a.id), 0) + 1;
export const markLabel = a => `${a.id}. ${a.note || a.type}`;

export function drawBadge(ctx, x, y, n, colour) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 9, 0, Math.PI * 2);
  ctx.fillStyle = colour;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 11px system-ui';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(n), x, y + 0.5);
  ctx.restore();
}

/** One annotation on the viewer: `left`/`top` is the frame's corner on screen, `k` screen px per frame px */
export function drawMark(ctx, a, left, top, k, { faded } = {}) {
  const c = a.colour ?? MARK_COLOUR;
  const at = v => v + 0.5;
  ctx.save();
  ctx.globalAlpha = faded ? 0.5 : 1;
  ctx.strokeStyle = c;
  ctx.fillStyle = c;
  ctx.lineWidth = 2.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (a.type === 'box') {
    ctx.strokeRect(left + a.rect.x * k, top + a.rect.y * k, a.rect.width * k, a.rect.height * k);
    if (a.id) drawBadge(ctx, left + a.rect.x * k, top + a.rect.y * k, a.id, c);
  } else if (a.type === 'pin') {
    const x = left + at(a.x) * k;
    const y = top + at(a.y) * k;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(5, k / 2 + 2), 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 2, 0, Math.PI * 2);
    ctx.fill();
    if (a.id) drawBadge(ctx, x + 14, y - 14, a.id, c);
  } else {
    const pts = a.points.map(([x, y]) => [left + at(x) * k, top + at(y) * k]);
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
    if (a.arrow && pts.length > 1) {
      const [x1, y1] = pts[pts.length - 2];
      const [x2, y2] = pts[pts.length - 1];
      const ang = Math.atan2(y2 - y1, x2 - x1);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - 13 * Math.cos(ang + 0.45), y2 - 13 * Math.sin(ang + 0.45));
      ctx.lineTo(x2 - 13 * Math.cos(ang - 0.45), y2 - 13 * Math.sin(ang - 0.45));
      ctx.closePath();
      ctx.fill();
    }
    if (a.id) drawBadge(ctx, pts[0][0], pts[0][1], a.id, c);
  }
  ctx.restore();
}

/** Drop near-duplicate points from a freehand line, so a stroke stays small */
export function simplifyPoints(points, min = 1.5) {
  const out = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= min) out.push(p);
  }
  const end = points[points.length - 1];
  if (out.length && end && out[out.length - 1] !== end) out.push(end);
  return out;
}
