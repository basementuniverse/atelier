// A compact frame player: the frame viewer widget's, the review card's and the
// web app's Export page. Frames come in as URLs (data URLs in a widget).
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { html, framesNamed, issuesAt } from './common.js';

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image failed to load'));
    img.src = src;
  });
}

const LEVEL = { error: 'fail', warn: 'warn', info: 'info' };

/**
 * meta: { canvas, pivot, baselineY, animations: { <name>: { fps, mode, contacts? } }, directions, mirror, stage, workingScale }
 * frames: { <animation>: { <direction>: [url, …] } }
 * issues: QA issues ({ level, where, message }); frames they name are marked.
 */
export function FramePlayer({ meta, frames, pixel = true, issues, initial = {}, maxZoom = 8 }) {
  const animations = Object.keys(frames);
  const [animation, setAnimation] = useState(initial.animation && frames[initial.animation] ? initial.animation : animations[0]);
  const dirs = Object.keys(frames[animation] ?? {});
  const [direction, setDirection] = useState(initial.direction && frames[animation]?.[initial.direction] ? initial.direction : dirs[0]);
  const dir = frames[animation]?.[direction] ? direction : dirs[0];
  const urls = frames[animation]?.[dir] ?? [];
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [guides, setGuides] = useState(meta.stage !== 'raw');
  const [zoom, setZoom] = useState(0);
  const [images, setImages] = useState([]);
  const canvasRef = useRef();
  const spec = meta.animations?.[animation] ?? {};
  const fps = spec.fps ?? 8;

  useEffect(() => {
    let live = true;
    setImages([]);
    Promise.all(urls.map(loadImage))
      .then(list => live && setImages(list))
      .catch(() => {});
    setIndex(i => Math.min(i, Math.max(0, urls.length - 1)));
    return () => (live = false);
  }, [urls.join('|')]);

  useEffect(() => {
    if (!playing || urls.length < 2) return;
    const t = setInterval(() => setIndex(i => (i + 1) % urls.length), 1000 / Math.max(1, fps));
    return () => clearInterval(t);
  }, [playing, fps, urls.length]);

  const w = images[0]?.width ?? meta.canvas.width;
  const h = images[0]?.height ?? meta.canvas.height;
  // fit about 320 px tall by default, in whole steps for pixel art
  const fit = Math.max(1, Math.min(maxZoom, Math.floor(320 / Math.max(w, h)) || 1));
  const k = zoom || fit;
  const here = issuesAt(issues, animation, dir);
  const flagged = useMemo(() => new Set(here.flatMap(i => framesNamed(i.message))), [here.map(i => i.message).join('|')]);
  const contacts = new Set(spec.contacts ?? []);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    c.width = w * k;
    c.height = h * k;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = !pixel;
    ctx.clearRect(0, 0, c.width, c.height);
    const img = images[index];
    if (img) ctx.drawImage(img, 0, 0, w * k, h * k);
    // pivot and baseline are in canvas pixels: only on normalised frames
    if (guides && w === meta.canvas.width && h === meta.canvas.height) {
      ctx.fillStyle = 'rgba(229,72,77,0.85)';
      ctx.fillRect(0, (meta.baselineY + 1) * k - 1, w * k, 1);
      ctx.fillStyle = 'rgba(0,144,255,0.95)';
      const px = (meta.pivot.x + 0.5) * k;
      const py = (meta.pivot.y + 0.5) * k;
      ctx.fillRect(px - 5, py, 11, 1);
      ctx.fillRect(px, py - 5, 1, 11);
    }
  }, [images, index, k, guides, pixel, w, h]);

  if (!animations.length) return html`<p class="muted">No frames yet.</p>`;
  const mirrored = meta.mirror?.[dir];
  return html`<div class="player">
    <div class="row player-controls">
      <select aria-label="Animation" value=${animation} onChange=${e => (setAnimation(e.target.value), setIndex(0))}>
        ${animations.map(a => html`<option value=${a}>${a}</option>`)}
      </select>
      <div class="seg" role="group" aria-label="Direction">
        ${dirs.map(d => html`<button type="button" class=${d === dir ? 'on' : ''} onClick=${() => setDirection(d)} title=${meta.mirror?.[d] ? `flipped from ${meta.mirror[d]}` : ''}>${d}</button>`)}
      </div>
      <button type="button" onClick=${() => setPlaying(p => !p)} aria-label=${playing ? 'Pause' : 'Play'}>${playing ? 'Pause' : 'Play'}</button>
      <button type="button" disabled=${playing} onClick=${() => setIndex(i => (i - 1 + urls.length) % urls.length)} aria-label="Previous frame">‹</button>
      <button type="button" disabled=${playing} onClick=${() => setIndex(i => (i + 1) % urls.length)} aria-label="Next frame">›</button>
      <label class="row" style="gap:4px">zoom
        <select aria-label="Zoom" value=${String(zoom)} onChange=${e => setZoom(Number(e.target.value))}>
          <option value="0">fit (${fit}×)</option>
          ${[1, 2, 3, 4, 6, 8, 12, 16].filter(z => z <= Math.max(maxZoom, fit)).map(z => html`<option value=${z}>${z}×</option>`)}
        </select>
      </label>
      <label class="row" style="gap:4px"><input type="checkbox" checked=${guides} onChange=${e => setGuides(e.target.checked)} /> pivot & baseline</label>
    </div>
    <div class="player-stage checker">
      <canvas ref=${canvasRef} class=${pixel ? 'pix' : ''} style=${`width:${w * k}px;height:${h * k}px`}></canvas>
    </div>
    <div class="muted player-meta">
      ${animation}/${dir}${mirrored ? ` (flipped from ${mirrored})` : ''} · frame ${index + 1} of ${urls.length} · ${fps} fps${spec.mode ? ` · ${spec.mode}` : ''} · ${w}×${h}${meta.stage ? ` · ${meta.stage}` : ''}
    </div>
    ${urls.length > 1 &&
    html`<div class="player-strip">
      ${urls.map(
        (u, i) => html`<button
          type="button"
          class=${`f${i === index ? ' cur' : ''}${flagged.has(i + 1) ? ' flagged' : ''}`}
          title=${`frame ${i + 1}${contacts.has(i) ? ' · contact' : ''}${flagged.has(i + 1) ? ' · flagged by QA' : ''}`}
          onClick=${() => (setPlaying(false), setIndex(i))}
        >
          <img class=${pixel ? 'pix' : ''} src=${u} alt=${`frame ${i + 1}`} />
          ${contacts.has(i) && html`<span class="tick" aria-hidden="true"></span>`}
        </button>`
      )}
    </div>`}
    ${here.length > 0 &&
    html`<ul class="issues">
      ${here.map(i => html`<li><span class=${`pill ${LEVEL[i.level] ?? ''}`}>${i.level}</span> ${i.message}</li>`)}
    </ul>`}
  </div>`;
}

/** Every QA issue, each linked to the part of the asset it's about */
export function IssueList({ issues, onPick }) {
  if (!issues?.length) return html`<p class="muted">No issues.</p>`;
  return html`<ul class="issues">
    ${issues.map(
      i => html`<li>
        <span class=${`pill ${LEVEL[i.level] ?? ''}`}>${i.level}</span>
        ${onPick && i.where.includes('/') ? html`<a href="#" onClick=${e => (e.preventDefault(), onPick(i.where))}>${i.where}</a>` : html`<strong>${i.where}</strong>`}: ${i.message}
      </li>`
    )}
  </ul>`;
}
