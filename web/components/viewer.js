import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { html } from './core.js';

export function loadImages(urls) {
  return Promise.all(
    urls.map(
      src =>
        new Promise(resolve => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = src;
        })
    )
  );
}

export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 64;
/** Space around the frame inside the viewer, so its edges can be scrolled clear of the border. */
export const VIEW_PAD = 24;
export const clampZoom = s => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, s));
export const isTyping = el =>
  !!el && (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'range', 'button'].includes(el.type)));

/** Zoom by a factor. Pixel art snaps to whole multiples at 100% and above, moving at least one step. */
export function stepZoom(s, factor, pixel) {
  let next = s * factor;
  if (pixel && next >= 1) next = factor > 1 ? Math.max(Math.round(next), Math.floor(s) + 1) : Math.min(Math.round(next), Math.ceil(s) - 1);
  if (pixel && factor < 1 && s > 1 && next < 1) next = 1;
  return clampZoom(next);
}

/**
 * Pan and zoom for one image in a `.viewer`: the image is drawn into a viewport-sized canvas laid over a
 * scrolling "sizer", so the scrollbars match the zoomed image at any zoom without a huge canvas.
 * `iw`×`ih` is the image in source pixels, and 100% zoom shows it `baseW` screen pixels wide (the asset
 * canvas width, for raw frames of another size). Until the user picks a zoom the image is fitted to the
 * viewer, no bigger than `fitCap`; a new `fitKey` fits again. The wheel zooms around the cursor, and
 * holding Space or the middle button pans.
 */
export function usePanZoom({ ready, image, fitKey, iw, ih, baseW = iw, pixel, fitCap = 8 }) {
  const [scale, setScale] = useState();
  const [vp, setVp] = useState({ w: 0, h: 0 });
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [outHeld, setOutHeld] = useState(false);
  const [dragging, setDragging] = useState(false);
  const scrollRef = useRef();
  const anchorRef = useRef();
  const dragRef = useRef();
  const fittedRef = useRef();
  const wheelRef = useRef(0);
  const liveRef = useRef();

  const s = scale ?? 1;
  const k = (s * baseW) / iw; // screen px per source px
  const cw = iw * k;
  const ch = ih * k;
  // The sizer depends only on the image, never on the viewport: sizing it to the viewport made a loop in
  // browsers whose scrollbars take up room (a fractional viewer height rounds up in clientHeight, so the
  // sizer overflowed by a fraction of a pixel, scrollbars appeared, the viewport shrank, they vanished...).
  // An image smaller than the viewport is centred by its offset instead.
  const sizerW = Math.ceil(cw + 2 * VIEW_PAD);
  const sizerH = Math.ceil(ch + 2 * VIEW_PAD);
  const x0 = Math.round(Math.max(VIEW_PAD, (vp.w - cw) / 2));
  const y0 = Math.round(Math.max(VIEW_PAD, (vp.h - ch) / 2));

  const fitScale = (cap = Infinity) => {
    // 2px spare so a fitted image can't overflow a viewport whose real size is a fraction smaller than
    // clientWidth/clientHeight say (that would bring in scrollbars, shrink the viewport and refit, in a loop)
    const spare = 2 * VIEW_PAD + 2;
    let f = Math.min((vp.w - spare) / baseW, (vp.h - spare) / ((ih * baseW) / iw));
    if (pixel && f >= 1) f = Math.floor(f);
    return clampZoom(Math.min(f, cap));
  };

  /** Zoom to `next`, keeping the point under (mx, my) in the viewer still (the centre by default). */
  const zoomTo = (next, mx = vp.w / 2, my = vp.h / 2) => {
    const el = scrollRef.current;
    next = clampZoom(next);
    fittedRef.current = fitKey; // the user has chosen a zoom: stop auto-fitting
    if (!el || next === s) return;
    anchorRef.current = { px: (mx + el.scrollLeft - x0) / s, py: (my + el.scrollTop - y0) / s, mx, my };
    setScale(next);
  };
  liveRef.current = { zoomTo, s, pixel };

  // fit the image until the user picks a zoom; following the viewer's size covers layout settling after
  // load and window resizes
  useEffect(() => {
    if (!vp.w || !image || fittedRef.current === fitKey) return;
    setScale(fitScale(fitCap));
  }, [vp.w, vp.h, image, fitKey]);

  // the viewport size, which shrinks when scrollbars appear
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setVp({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ready]);

  // the mouse wheel zooms around the cursor
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = e => {
      e.preventDefault();
      const { zoomTo, s, pixel } = liveRef.current;
      const dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 800 : 1);
      const r = el.getBoundingClientRect();
      if (!pixel) return zoomTo(s * Math.exp(-dy * 0.002), e.clientX - r.left, e.clientY - r.top);
      // pixel art moves in whole steps: one per wheel notch, or per ~notch of trackpad travel
      wheelRef.current += dy;
      if (Math.abs(wheelRef.current) < 50) return;
      const factor = wheelRef.current < 0 ? 1.25 : 0.8;
      wheelRef.current = 0;
      zoomTo(stepZoom(s, factor, true), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ready]);

  // hold Space to pan; Alt/Shift turns the zoom tool to zoom out
  useEffect(() => {
    const down = e => {
      if (e.key === 'Alt' || e.key === 'Shift') setOutHeld(true);
      if (e.code !== 'Space' || isTyping(e.target) || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      setSpaceHeld(true);
    };
    const up = e => {
      if (e.key === 'Alt' || e.key === 'Shift') setOutHeld(false);
      if (e.code === 'Space') {
        if (!isTyping(e.target)) e.preventDefault(); // stops a focused button from being pressed
        setSpaceHeld(false);
      }
    };
    const blur = () => (setSpaceHeld(false), setOutHeld(false));
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => (window.removeEventListener('keydown', down), window.removeEventListener('keyup', up), window.removeEventListener('blur', blur));
  }, []);

  // after a zoom, scroll so the anchor point stays under the cursor
  useLayoutEffect(() => {
    const a = anchorRef.current;
    const el = scrollRef.current;
    anchorRef.current = undefined;
    if (!a || !el) return;
    el.scrollLeft = a.px * s + x0 - a.mx;
    el.scrollTop = a.py * s + y0 - a.my;
  }, [scale]);

  /** Pointer down in the viewer with `tool` ('pan', 'zoom' or another, which calls `other(mx, my)`) */
  const pointerDown = (e, tool, other) => {
    const el = scrollRef.current;
    const r = el.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    if (mx >= el.clientWidth || my >= el.clientHeight) return; // on a scrollbar
    const mode = e.button === 1 || spaceHeld || tool === 'pan' ? 'pan' : e.button === 0 ? tool : undefined;
    if (mode === 'pan') {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      dragRef.current = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop };
      setDragging(true);
    } else if (mode === 'zoom') zoomTo(stepZoom(s, e.altKey || e.shiftKey ? 0.5 : 2, pixel), mx, my);
    else if (mode) other?.(mx, my);
  };
  const pointerMove = e => {
    const g = dragRef.current;
    if (!g) return;
    scrollRef.current.scrollLeft = g.sl - (e.clientX - g.x);
    scrollRef.current.scrollTop = g.st - (e.clientY - g.y);
  };
  const endDrag = () => {
    dragRef.current = undefined;
    setDragging(false);
  };
  const cursor = (tool, idle = 'default') =>
    dragging ? 'grabbing' : spaceHeld || tool === 'pan' ? 'grab' : tool === 'zoom' ? (outHeld ? 'zoom-out' : 'zoom-in') : idle;

  return { scrollRef, vp, s, k, cw, ch, sizerW, sizerH, x0, y0, fitScale, zoomTo, pointerDown, pointerMove, endDrag, cursor };
}

/** Size a viewer's canvas to the w×h viewport at device resolution and clear it; drawing is in CSS pixels. */
export function beginViewerDraw(c, w, h) {
  const dpr = window.devicePixelRatio || 1;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
  }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return ctx;
}

/** The checkerboard behind a cw×ch image at (left, top), drawn only where it's inside the w×h viewport */
export function drawChecker(ctx, left, top, cw, ch, w, h, tile) {
  const vx0 = Math.max(0, left);
  const vy0 = Math.max(0, top);
  const vx1 = Math.min(w, left + cw);
  const vy1 = Math.min(h, top + ch);
  if (vx1 <= vx0 || vy1 <= vy0) return;
  const cs = getComputedStyle(document.documentElement);
  ctx.save();
  ctx.beginPath();
  ctx.rect(vx0, vy0, vx1 - vx0, vy1 - vy0);
  ctx.clip();
  ctx.fillStyle = cs.getPropertyValue('--cell').trim();
  ctx.fillRect(vx0, vy0, vx1 - vx0, vy1 - vy0);
  ctx.fillStyle = cs.getPropertyValue('--cell2').trim();
  for (let j = Math.floor((vy0 - top) / tile); j < Math.ceil((vy1 - top) / tile); j++)
    for (let i = Math.floor((vx0 - left) / tile); i < Math.ceil((vx1 - left) / tile); i++)
      if ((i + j) & 1) ctx.fillRect(left + i * tile, top + j * tile, tile, tile);
  ctx.restore();
}

/** The zoom slider, percentage box and Fit button for a `usePanZoom` viewer */
export function ZoomControls({ pz, pixel, pctTitle, fitTitle }) {
  const { s, zoomTo, fitScale } = pz;
  return html`
    <label class="row" style="gap:6px">
      zoom
      <input
        type="range"
        min=${Math.log2(ZOOM_MIN)}
        max=${Math.log2(ZOOM_MAX)}
        step="0.01"
        value=${Math.log2(s)}
        onInput=${e => {
          const v = 2 ** Number(e.target.value);
          zoomTo(pixel && v >= 1 ? Math.round(v) : v);
        }}
      />
    </label>
    <label class="row" style="gap:4px" title=${pctTitle}>
      <input
        type="number"
        class="zoom-pct"
        aria-label="Zoom percent"
        min=${ZOOM_MIN * 100}
        max=${ZOOM_MAX * 100}
        step="1"
        value=${Math.round(s * 100)}
        onChange=${e => {
          const v = Number(e.target.value);
          const next = v > 0 ? clampZoom(v / 100) : s;
          e.target.value = Math.round(next * 100);
          zoomTo(next);
        }}
      />%
    </label>
    <button title=${fitTitle} onClick=${() => zoomTo(fitScale())}>Fit</button>
  `;
}

/** One image at full size in a modal, with the asset viewer's pan and zoom. Esc or the backdrop closes it. */
export function ImageModal({ src, title, pixel, onClose }) {
  const dialogRef = useRef();
  const canvasRef = useRef();
  const drawRef = useRef();
  const [img, setImg] = useState();
  const [failed, setFailed] = useState(false);
  const [tool, setTool] = useState('pan');

  useEffect(() => {
    let live = true;
    setImg(undefined);
    setFailed(false);
    loadImages([src]).then(([i]) => live && (i ? setImg(i) : setFailed(true)));
    return () => (live = false);
  }, [src]);

  useLayoutEffect(() => {
    const dlg = dialogRef.current;
    dlg.showModal();
    return () => dlg.open && dlg.close();
  }, []);

  // Esc closes; H and Z pick the tools, as in the asset viewer
  useEffect(() => {
    const down = e => {
      if (e.key === 'Escape') return e.preventDefault(), onClose();
      if (isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const t = { h: 'pan', z: 'zoom' }[e.key.toLowerCase()];
      if (t) setTool(t);
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, []);

  const pz = usePanZoom({ ready: true, image: img, fitKey: src, iw: img?.naturalWidth ?? 1, ih: img?.naturalHeight ?? 1, pixel });

  drawRef.current = () => {
    const c = canvasRef.current;
    const el = pz.scrollRef.current;
    if (!c || !el) return;
    const { w, h } = pz.vp;
    const ctx = beginViewerDraw(c, w, h);
    if (!img) return;
    const left = pz.x0 - el.scrollLeft;
    const top = pz.y0 - el.scrollTop;
    drawChecker(ctx, left, top, pz.cw, pz.ch, w, h, pixel ? Math.max(8, Math.round(2 * pz.k)) : 12);
    ctx.imageSmoothingEnabled = !pixel;
    ctx.drawImage(img, left, top, pz.cw, pz.ch);
  };
  useLayoutEffect(() => drawRef.current());

  // closing unmounts the modal, whose cleanup closes the <dialog>: its own close event isn't relied on
  const close = () => onClose();
  return html`
    <dialog
      class=${`image-modal${pixel ? ' crisp' : ''}`}
      ref=${dialogRef}
      onCancel=${e => (e.preventDefault(), close())}
      onClick=${e => e.target === dialogRef.current && close()}
    >
      <div class="image-modal-body">
        <div class="row" style="justify-content:space-between">
          <div class="row" style="gap:8px">
            <strong style="overflow-wrap:anywhere">${title}</strong>
            ${img && html`<span class="muted">${img.naturalWidth}×${img.naturalHeight}</span>`}
          </div>
          <button title="Close (Esc)" onClick=${close}>Close</button>
        </div>
        <div class="row">
          <span class="seg">
            ${[
              ['pan', 'Pan', 'Drag to move around (H, or hold Space)'],
              ['zoom', 'Zoom', 'Click to zoom in, Alt- or Shift-click to zoom out (Z)'],
            ].map(([t, label, tip]) => html`<button class=${tool === t ? 'on' : ''} title=${tip} onClick=${() => setTool(t)}>${label}</button>`)}
          </span>
          <${ZoomControls} pz=${pz} pixel=${pixel} pctTitle="Zoom, relative to the image's own size" fitTitle="Fit the image in the viewer" />
        </div>
        <div class="viewer">
          <div
            class="viewer-scroll"
            ref=${pz.scrollRef}
            style=${{ cursor: pz.cursor(tool) }}
            onScroll=${() => drawRef.current()}
            onPointerDown=${e => pz.pointerDown(e, tool)}
            onPointerMove=${pz.pointerMove}
            onPointerUp=${pz.endDrag}
            onPointerCancel=${pz.endDrag}
            onMouseDown=${e => e.button === 1 && e.preventDefault()}
          >
            <div style=${{ width: `${pz.sizerW}px`, height: `${pz.sizerH}px` }}></div>
          </div>
          <canvas ref=${canvasRef}></canvas>
          ${!img && html`<p class="muted empty">${failed ? "This image couldn't be loaded." : 'Loading…'}</p>`}
        </div>
      </div>
    </dialog>
  `;
}

// Markup (Phase 6): annotations, a mask and a paint-over, drawn on the asset viewer
