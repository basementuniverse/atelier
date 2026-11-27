// The mask painter (Phase 6), shared by the web app's request page and the
// MCP Apps widget (Phase 20): paint the part of a frame edit_image may change.
import { useEffect, useRef, useState } from 'preact/hooks';
import { html, loadImages } from './common.js';

export const MASK_COLOUR = '#ff2d6f';

/** A canvas at a frame's own resolution, for a mask or a paint-over */
export function makeLayer(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Paint (or erase) one round dab. `hard` paints whole pixels, so pixel-art paint stays crisp. */
export function dab(ctx, x, y, size, colour, { erase = false, hard = false } = {}) {
  ctx.save();
  ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  ctx.fillStyle = colour;
  if (hard) {
    const r = size / 2;
    const fx = Math.floor(x);
    const fy = Math.floor(y);
    if (size <= 1.5) ctx.fillRect(fx, fy, 1, 1);
    else
      for (let py = Math.floor(y - r); py < Math.ceil(y + r); py++)
        for (let px = Math.floor(x - r); px < Math.ceil(x + r); px++) {
          const dx = px + 0.5 - x;
          const dy = py + 0.5 - y;
          if (dx * dx + dy * dy <= r * r) ctx.fillRect(px, py, 1, 1);
        }
  } else {
    ctx.beginPath();
    ctx.arc(x, y, size / 2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** Dabs along the line from a to b (a single dab when they're the same point) */
export function strokeLayer(canvas, a, b, size, colour, opts) {
  const ctx = canvas.getContext('2d');
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / Math.max(0.5, size / 4)));
  for (let i = 1; i <= steps; i++) dab(ctx, a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps, size, colour, opts);
}

/** Mask shortcuts: 'sprite' (every visible pixel of the frame), 'invert', 'all' or 'clear' */
export function fillMask(canvas, mode, sprite) {
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d');
  if (mode === 'clear') return ctx.clearRect(0, 0, width, height);
  if (mode === 'all') {
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = MASK_COLOUR;
    return ctx.fillRect(0, 0, width, height);
  }
  const data = ctx.getImageData(0, 0, width, height);
  let px;
  if (mode === 'sprite') {
    const t = makeLayer(width, height).getContext('2d');
    t.drawImage(sprite, 0, 0);
    px = t.getImageData(0, 0, width, height).data;
  }
  for (let i = 0; i < data.data.length; i += 4) {
    const on = mode === 'invert' ? data.data[i + 3] <= 127 : data.data[i + 3] > 127 || px[i + 3] > 8;
    data.data[i] = 255;
    data.data[i + 1] = 45;
    data.data[i + 2] = 111;
    data.data[i + 3] = on ? 255 : 0;
  }
  ctx.putImageData(data, 0, 0);
}

/** Whether anything is painted on a layer */
export function layerEmpty(canvas) {
  const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 8) return false;
  return true;
}

/** A painted mask layer as the server wants it: opaque, white = change, black = keep */
export function maskDataUrl(canvas) {
  const { width, height } = canvas;
  const src = canvas.getContext('2d').getImageData(0, 0, width, height);
  const out = makeLayer(width, height);
  const o = out.getContext('2d');
  const data = o.createImageData(width, height);
  for (let i = 0; i < src.data.length; i += 4) {
    const v = src.data[i + 3] > 127 ? 255 : 0;
    data.data[i] = data.data[i + 1] = data.data[i + 2] = v;
    data.data[i + 3] = 255;
  }
  o.putImageData(data, 0, 0);
  return out.toDataURL('image/png');
}

/** A saved black/white mask drawn back as a tinted layer (into `canvas`, or a new one) */
export async function loadMaskLayer(url, width, height, canvas = makeLayer(width, height)) {
  const [m] = await loadImages([url]);
  if (!m) return canvas;
  const t = makeLayer(width, height).getContext('2d');
  t.drawImage(m, 0, 0);
  const data = t.getImageData(0, 0, width, height);
  for (let i = 0; i < data.data.length; i += 4) {
    const on = data.data[i] > 127;
    data.data[i] = 255;
    data.data[i + 1] = 45;
    data.data[i + 2] = 111;
    data.data[i + 3] = on ? 255 : 0;
  }
  canvas.getContext('2d').putImageData(data, 0, 0);
  return canvas;
}

/** A saved paint-over drawn back into a layer */
export async function loadPaintLayer(url, width, height) {
  const canvas = makeLayer(width, height);
  const [p] = await loadImages([url]);
  if (p) canvas.getContext('2d').drawImage(p, 0, 0);
  return canvas;
}

/**
 * Paint a mask over one frame. `image` is the frame (a URL or data URL) at `width` × `height`;
 * `mask` a saved mask to show (a finished request). `onSubmit({ mask, note })` gets the mask as the
 * server wants it (white = change); `onCancel` drops the request.
 */
export function MaskEditor({ image, width, height, label, mask, disabled, onSubmit, onCancel, submitLabel = 'Use this mask', maxZoomWidth = 640 }) {
  const maskRef = useRef();
  const [img, setImg] = useState();
  const [brush, setBrush] = useState(Math.max(2, Math.round(Math.max(width, height) / 12)));
  const [erase, setErase] = useState(false);
  const [opacity, setOpacity] = useState(0.55);
  const [zoom, setZoom] = useState(() => Math.max(1, Math.min(12, Math.floor(maxZoomWidth / Math.max(width, height)))));
  const [note, setNote] = useState('');
  const [error, setError] = useState();
  const [busy, setBusy] = useState(false);
  const last = useRef();

  useEffect(() => {
    loadImages([image]).then(([i]) => setImg(i));
  }, [image]);

  // a finished request shows the saved mask
  useEffect(() => {
    if (mask && maskRef.current) loadMaskLayer(mask, width, height, maskRef.current);
  }, [mask]);

  const toPixel = e => {
    const rect = maskRef.current.getBoundingClientRect();
    return { x: ((e.clientX - rect.left) / rect.width) * width, y: ((e.clientY - rect.top) / rect.height) * height };
  };

  const paint = e => {
    if (disabled || !(e.buttons & 1)) return;
    const p = toPixel(e);
    strokeLayer(maskRef.current, last.current ?? p, p, brush, MASK_COLOUR, { erase: erase || e.altKey });
    last.current = p;
  };

  const fill = mode => fillMask(maskRef.current, mode, img);

  const run = async fn => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const submit = () =>
    run(async () => {
      if (layerEmpty(maskRef.current)) throw new Error('The mask is empty: paint the area to change first');
      await onSubmit({ mask: maskDataUrl(maskRef.current), note: note || undefined });
    });

  const w = width * zoom;
  const h = height * zoom;
  return html`
    <p class="muted">
      ${label ? `${label} · ` : ''}${width}×${height}. Paint over what may change; everything else is kept.${!disabled && ' Hold Alt to erase.'}
    </p>
    <div class="editor">
      <div class="card stage">
        <div class="maskwrap checker" style=${`width:${w}px;height:${h}px`}>
          ${img && html`<img class="pix" src=${image} width=${w} height=${h} alt="frame" />`}
          <canvas
            ref=${maskRef}
            width=${width}
            height=${height}
            style=${`width:${w}px;height:${h}px;opacity:${opacity}`}
            onPointerDown=${e => (e.target.setPointerCapture(e.pointerId), (last.current = undefined), paint(e))}
            onPointerMove=${paint}
            onPointerUp=${() => (last.current = undefined)}
          />
        </div>
      </div>
      <div class="stack">
        ${!disabled &&
        html`<div class="card stack">
          <div class="seg">
            <button class=${!erase ? 'on' : ''} onClick=${() => setErase(false)}>Paint</button>
            <button class=${erase ? 'on' : ''} onClick=${() => setErase(true)}>Erase</button>
          </div>
          <label>Brush ${brush}px<input type="range" min="1" max=${Math.max(8, Math.round(Math.max(width, height) / 3))} value=${brush} onInput=${e => setBrush(Number(e.target.value))} /></label>
          <div class="row">
            <button onClick=${() => fill('sprite')} disabled=${!img}>Whole sprite</button>
            <button onClick=${() => fill('invert')}>Invert</button>
            <button onClick=${() => fill('all')}>All</button>
            <button onClick=${() => fill('clear')}>Clear</button>
          </div>
        </div>`}
        <div class="card stack">
          <label>Zoom ${zoom}×<input type="range" min="1" max="16" value=${zoom} onInput=${e => setZoom(Number(e.target.value))} /></label>
          <label>Overlay<input type="range" min="0.1" max="1" step="0.05" value=${opacity} onInput=${e => setOpacity(Number(e.target.value))} /></label>
        </div>
        ${!disabled &&
        html`<div class="card stack">
          <label>Note for Claude (optional)<textarea value=${note} onInput=${e => setNote(e.target.value)} placeholder="e.g. replace the sword with an axe" /></label>
          <div class="row">
            <button class="primary" disabled=${busy} onClick=${submit}>${submitLabel}</button>
            ${onCancel && html`<button class="danger" disabled=${busy} onClick=${() => run(onCancel)}>Cancel</button>`}
          </div>
          ${error && html`<p class="error-box">${error}</p>`}
        </div>`}
      </div>
    </div>
  `;
}
