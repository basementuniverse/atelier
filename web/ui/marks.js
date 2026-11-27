// Marks on frames (Phase 6), shared by the web app's asset editor and the MCP
// Apps widget (Phase 20): numbered pins, boxes and arrows, each with a note.
import { useEffect, useRef, useState } from 'preact/hooks';
import { html, loadImages } from './common.js';

export const MARK_COLOUR = '#ff3b30';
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

const half = v => Math.round(v * 2) / 2;
/** screen px round the frame, so a badge on a mark at its edge isn't cut off */
const MARGIN = 16;
const MARK_KINDS = [
  ['pin', 'Pin', 'Click to pin a note on a spot'],
  ['box', 'Box', 'Drag a box round an area'],
  ['stroke', 'Arrow', 'Drag a line'],
];

/**
 * Frames with marks on them. `frames` is { animation: { direction: [url, …] } } (one stage), `start`
 * the { animation, direction, frame } (1-based) to show first. Given `onChange`, the user adds pins,
 * boxes and arrows (positions in the frame's own pixels, `at` "animation/direction/frame") and writes a
 * note on each; without it, `marks` are shown as they are (Claude's, for the user to look at).
 */
export function MarkupEditor({ frames, start, marks = [], onChange, pixel = true, maxZoomWidth = 560 }) {
  const editable = !!onChange;
  const animations = Object.keys(frames);
  const [where, setWhere] = useState(() => {
    const animation = start?.animation && frames[start.animation] ? start.animation : animations[0];
    const dirs = Object.keys(frames[animation] ?? {});
    const direction = start?.direction && frames[animation]?.[start.direction] ? start.direction : dirs[0];
    return { animation, direction, frame: Math.max(1, Math.min(start?.frame ?? 1, frames[animation]?.[direction]?.length ?? 1)) };
  });
  const [tool, setTool] = useState('pin');
  const [arrow, setArrow] = useState(true);
  const [img, setImg] = useState();
  const [zoom, setZoom] = useState();
  const [draft, setDraft] = useState();
  const canvas = useRef();
  const gesture = useRef();
  const at = `${where.animation}/${where.direction}/${where.frame}`;
  const list = frames[where.animation]?.[where.direction] ?? [];
  const src = list[where.frame - 1];

  useEffect(() => {
    let live = true;
    loadImages([src]).then(([i]) => {
      if (!live) return;
      setImg(i ?? undefined);
      if (i) setZoom(z => z ?? Math.max(1, Math.min(12, Math.floor(maxZoomWidth / Math.max(i.naturalWidth, i.naturalHeight)))));
    });
    return () => (live = false);
  }, [src]);

  const k = zoom ?? 1;
  useEffect(() => {
    const c = canvas.current;
    if (!c || !img) return;
    const [w, h] = [img.naturalWidth * k, img.naturalHeight * k];
    c.width = w + MARGIN * 2;
    c.height = h + MARGIN * 2;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = !pixel;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(img, MARGIN, MARGIN, w, h);
    ctx.save();
    ctx.strokeStyle = 'rgba(128, 128, 128, 0.6)';
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(MARGIN - 0.5, MARGIN - 0.5, w + 1, h + 1);
    ctx.restore();
    for (const m of marks) if (m.at === at) drawMark(ctx, m, MARGIN, MARGIN, k);
    if (draft) drawMark(ctx, { ...draft, id: 0 }, MARGIN, MARGIN, k, { faded: true });
  }, [img, k, marks, draft, at]);

  const go = next => setWhere(w => ({ ...w, ...next }));
  const goTo = a => {
    const [animation, direction, frame] = a.at.split('/');
    if (frames[animation]?.[direction]) setWhere({ animation, direction, frame: Number(frame) });
  };
  const toPixel = e => {
    const r = canvas.current.getBoundingClientRect();
    const scale = r.width / canvas.current.width;
    return { x: ((e.clientX - r.left) / scale - MARGIN) / k, y: ((e.clientY - r.top) / scale - MARGIN) / k };
  };
  const add = mark => onChange([...marks, { ...mark, at, note: '', id: nextMarkId(marks) }]);
  const down = e => {
    if (!editable || !img) return;
    const p = toPixel(e);
    if (p.x < 0 || p.y < 0 || p.x >= img.naturalWidth || p.y >= img.naturalHeight) return;
    if (tool === 'pin') return add({ type: 'pin', x: Math.floor(p.x), y: Math.floor(p.y) });
    e.target.setPointerCapture(e.pointerId);
    gesture.current = { start: p, points: [[half(p.x), half(p.y)]] };
  };
  const move = e => {
    const g = gesture.current;
    if (!g) return;
    const p = toPixel(e);
    if (tool === 'box') {
      const x = Math.floor(Math.min(g.start.x, p.x));
      const y = Math.floor(Math.min(g.start.y, p.y));
      g.mark = { type: 'box', rect: { x, y, width: Math.max(1, Math.ceil(Math.max(g.start.x, p.x)) - x), height: Math.max(1, Math.ceil(Math.max(g.start.y, p.y)) - y) } };
    } else {
      g.points.push([half(p.x), half(p.y)]);
      g.mark = { type: 'stroke', points: [...g.points], arrow };
    }
    setDraft(g.mark);
  };
  const up = () => {
    const g = gesture.current;
    gesture.current = undefined;
    setDraft(undefined);
    if (!g?.mark) return;
    if (g.mark.type === 'box' && g.mark.rect.width * g.mark.rect.height >= 2) add(g.mark);
    if (g.mark.type === 'stroke') {
      const points = simplifyPoints(g.points);
      if (points.length >= 2) add({ type: 'stroke', points, arrow });
    }
  };
  const setNote = (id, note) => onChange(marks.map(m => (m.id === id ? { ...m, note } : m)));
  const remove = id => onChange(marks.filter(m => m.id !== id));
  const marked = new Set(marks.map(m => m.at));

  return html`<div class="markup stack">
    <div class="row">
      ${animations.length > 1 &&
      html`<select aria-label="Animation" value=${where.animation} onChange=${e => {
        const animation = e.target.value;
        const dirs = Object.keys(frames[animation]);
        go({ animation, direction: frames[animation][where.direction] ? where.direction : dirs[0], frame: 1 });
      }}>${animations.map(a => html`<option value=${a}>${a}</option>`)}</select>`}
      <div class="seg">
        ${Object.keys(frames[where.animation] ?? {}).map(d => html`<button type="button" class=${d === where.direction ? 'on' : ''} onClick=${() => go({ direction: d, frame: Math.min(where.frame, frames[where.animation][d].length) })}>${d}</button>`)}
      </div>
      <div class="row frame-step">
        <button type="button" aria-label="Previous frame" disabled=${where.frame <= 1} onClick=${() => go({ frame: where.frame - 1 })}>‹</button>
        <span>frame ${where.frame} of ${list.length}</span>
        <button type="button" aria-label="Next frame" disabled=${where.frame >= list.length} onClick=${() => go({ frame: where.frame + 1 })}>›</button>
      </div>
      <label class="row muted">Zoom<input type="range" min="1" max="16" value=${k} onInput=${e => setZoom(Number(e.target.value))} /></label>
    </div>
    ${editable &&
    html`<div class="row">
      <div class="seg">${MARK_KINDS.map(([t, label, tip]) => html`<button type="button" title=${tip} class=${tool === t ? 'on' : ''} onClick=${() => setTool(t)}>${label}</button>`)}</div>
      ${tool === 'stroke' && html`<label class="row"><input type="checkbox" checked=${arrow} onChange=${e => setArrow(e.target.checked)} /> arrowhead</label>`}
      <span class="muted">${MARK_KINDS.find(([t]) => t === tool)[2]} on the frame, then write what it's about.</span>
    </div>`}
    <div class="stage markup-stage">
      ${img ? html`<canvas ref=${canvas} class=${`checker${editable ? ' marking' : ''}`} onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} />` : html`<p class="muted">${src ? 'Loading…' : 'No frame here.'}</p>`}
    </div>
    <div class="player-strip">
      ${list.map((_, i) => html`<button type="button" class=${`f${i + 1 === where.frame ? ' cur' : ''}${marked.has(`${where.animation}/${where.direction}/${i + 1}`) ? ' flagged' : ''}`} onClick=${() => go({ frame: i + 1 })}><img class="pix" src=${list[i]} alt=${`frame ${i + 1}`} /></button>`)}
    </div>
    ${marks.length > 0 &&
    html`<ol class="marks">
      ${marks.map(
        m => html`<li class=${m.at === at ? 'here' : ''}>
          <button type="button" class="link" onClick=${() => goTo(m)}>${m.id}. ${m.at}</button>
          ${editable
            ? html`<input type="text" aria-label=${`Note for mark ${m.id}`} value=${m.note} placeholder="what this is about" onInput=${e => setNote(m.id, e.target.value)} /><button type="button" class="danger" aria-label=${`Remove mark ${m.id}`} onClick=${() => remove(m.id)}>✕</button>`
            : html`<span>${m.note || m.type}</span>`}
        </li>`
      )}
    </ol>`}
  </div>`;
}
