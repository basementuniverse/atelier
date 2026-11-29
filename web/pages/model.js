// The Model page (SPEC §11, Phase 7): an asset's 3D model in an orbit view, a
// ring of every direction rendered live, the fit against the source, a lit
// preview, rendering directions into frames, and the box editor. Phase 14 adds
// the report card and direction audit, the angle each still was drawn at on the
// ring, handles on the fit, and painting the texture.
//
// Every picture that becomes or judges a frame is drawn by /render/raster.js,
// the module tools render with in Node, so this page shows exactly what a tool
// writes. three.js only draws the orbit view.
import { h } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { fitScale, viewCamera } from '/render/camera.js';
import { apiHeaders } from '../session.js';
import { loadScene } from '/render/gltf.js';
import { frontMatrix, groundScene, render, scenePoints } from '/render/raster.js';
import { bleedTexture, primitiveMeshes } from '/render/primitives.js';
import { ModelReport } from '../components/model-report.js';
import { TexturePaint } from '../components/texture-paint.js';

const html = htm.bind(h);

async function api(path, opts = {}) {
  const res = await fetch(`/api/${path}`, {
    method: opts.method ?? 'GET',
    headers: apiHeaders(opts.body !== undefined),
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
  return data;
}

const COMPASS = { s: 0, sw: -45, w: -90, nw: -135, n: 180, ne: 135, e: 90, se: 45 };
const round = (v, p = 2) => Math.round(v * 10 ** p) / 10 ** p;
const wrap = d => {
  let v = (((d % 360) + 360) % 360);
  if (v > 180) v -= 360;
  return v;
};

// -----------------------------------------------------------------------------
// Loading a model for the shared renderer
// -----------------------------------------------------------------------------

async function decodeImage(img) {
  if (!img) return null;
  const bitmap = await createImageBitmap(new Blob([img.bytes], { type: img.mimeType }));
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0);
  return { width: bitmap.width, height: bitmap.height, data: ctx.getImageData(0, 0, bitmap.width, bitmap.height).data };
}

/** A GLB as the renderer takes it: set on the ground, textures decoded */
async function loadModel(url) {
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const scene = loadScene(bytes);
  const { radius, size } = groundScene(scene);
  const textures = await Promise.all(scene.images.map(decodeImage));
  return { scene, textures, radius, size, bytes };
}

async function sceneOf(meshes, textureUrl) {
  const scene = { meshes: meshes.map(m => ({ ...m, node: 0 })), images: [] };
  const textures = textureUrl ? [bleedTexture(await decodeImage({ bytes: new Uint8Array(await (await fetch(textureUrl)).arrayBuffer()), mimeType: 'image/png' }))] : [];
  return { scene, textures };
}

/** An RGBA pass into a canvas element, scaled up */
function paint(canvas, img, zoom = 1, smooth = true) {
  if (!canvas || !img) return;
  canvas.width = img.width * zoom;
  canvas.height = img.height * zoom;
  const ctx = canvas.getContext('2d');
  const tmp = document.createElement('canvas');
  tmp.width = img.width;
  tmp.height = img.height;
  tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  ctx.imageSmoothingEnabled = smooth;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(tmp, 0, 0, canvas.width, canvas.height);
}

/** The view a fit (or a guess) says a frame was drawn at, in that frame's pixels */
function frameView(d, fit, size) {
  const ws = d.workingScale;
  const expected = {
    x: (d.asset.pivot.x + 0.5) * ws + (size.width - Math.round(d.asset.canvas.width * ws)) / 2,
    y: (d.asset.baselineY + 1) * ws + (size.height - Math.round(d.asset.canvas.height * ws)),
  };
  return {
    pitch: fit.pitch,
    yaw: (d.yaws[fit.direction] ?? COMPASS[fit.direction] ?? 0) + fit.yaw,
    scale: fit.scale * ws,
    origin: { x: expected.x + fit.offset[0] * ws, y: expected.y + fit.offset[1] * ws },
    width: size.width,
    height: size.height,
  };
}

// -----------------------------------------------------------------------------
// The orbit view (three.js)
// -----------------------------------------------------------------------------

function OrbitView({ glbUrl, frontYaw, view, gameYaw, game }) {
  const host = useRef();
  const state = useRef({});
  const [error, setError] = useState();
  useEffect(() => {
    let disposed = false;
    (async () => {
      try {
        const THREE = await import('three');
        const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');
        const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
        if (disposed) return;
        const w = 420, hgt = 340;
        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        renderer.setPixelRatio(devicePixelRatio);
        renderer.setSize(w, hgt);
        host.current.replaceChildren(renderer.domElement);
        const scene = new THREE.Scene();
        scene.add(new THREE.HemisphereLight(0xffffff, 0x666666, 2));
        const sun = new THREE.DirectionalLight(0xffffff, 2);
        sun.position.set(-2, 4, 3);
        scene.add(sun);
        const grid = new THREE.GridHelper(4, 16, 0x888888, 0x555555);
        scene.add(grid);
        const turn = new THREE.Group();
        scene.add(turn);
        const persp = new THREE.PerspectiveCamera(35, w / hgt, 0.01, 100);
        const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
        const controls = new OrbitControls(persp, renderer.domElement);
        const gltf = await new GLTFLoader().loadAsync(glbUrl);
        if (disposed) return;
        const root = gltf.scene;
        const box = new THREE.Box3().setFromObject(root);
        const centre = box.getCenter(new THREE.Vector3());
        root.position.set(-centre.x, -box.min.y, -centre.z);
        turn.add(root);
        const size = box.getSize(new THREE.Vector3());
        const reach = Math.max(size.x, size.y, size.z);
        grid.scale.setScalar(reach / 2);
        persp.position.set(reach * 1.2, reach * 1.1, reach * 2);
        controls.target.set(0, size.y / 2, 0);
        controls.update();
        state.current = { THREE, renderer, scene, persp, ortho, controls, turn, reach, size, w, hgt };
        const loop = () => {
          if (disposed) return;
          const s = state.current;
          renderer.render(scene, s.game ? ortho : persp);
          requestAnimationFrame(loop);
        };
        loop();
      } catch (e) {
        setError(e.message);
      }
    })();
    return () => {
      disposed = true;
      state.current.renderer?.dispose();
    };
  }, [glbUrl]);
  // the front and the game camera follow the page's state
  useEffect(() => {
    const s = state.current;
    if (!s.turn) return;
    s.turn.rotation.y = (frontYaw * Math.PI) / 180;
    s.game = game;
    s.controls.enabled = !game;
    if (game) {
      const p = (view.pitch * Math.PI) / 180;
      const y = (gameYaw * Math.PI) / 180;
      const d = s.reach * 4;
      // the figure turned by yaw is the camera turned by −yaw round it
      s.ortho.position.set(Math.sin(-y) * Math.cos(p) * d, Math.sin(p) * d, Math.cos(-y) * Math.cos(p) * d);
      const half = s.reach * 0.75;
      s.ortho.left = -half * (s.w / s.hgt);
      s.ortho.right = half * (s.w / s.hgt);
      s.ortho.top = half;
      s.ortho.bottom = -half;
      s.ortho.lookAt(0, s.size.y / 3, 0);
      s.ortho.updateProjectionMatrix();
    }
  });
  return html`<div class="model-orbit" ref=${host}>${error && html`<p class="error-box">${error}</p>`}</div>`;
}

// -----------------------------------------------------------------------------
// The ring: every direction, rendered live by the shared renderer
// -----------------------------------------------------------------------------

function DirectionRing({ model, d, frontYaw, directions, selected, onSelect, drawn = [] }) {
  const [shots, setShots] = useState({});
  const size = directions.length > 16 ? 48 : directions.length > 8 ? 64 : 84;
  useEffect(() => {
    if (!model) return;
    let cancelled = false;
    setShots({});
    const origin = { x: size / 2, y: size * 0.78 };
    const views = directions.map(dir => ({ pitch: d.view.pitch, yaw: d.yaws[dir] ?? 0 }));
    const scale = fitScale(scenePoints(model.scene, frontMatrix(frontYaw)), views, { width: size, height: size, origin, fill: 0.9 });
    const queue = [...directions];
    const next = () => {
      if (cancelled || !queue.length) return;
      const dir = queue.shift();
      const cam = viewCamera({ ...d.view, yaw: d.yaws[dir] ?? 0, width: size, height: size, scale, origin, radius: model.radius });
      const r = render(model.scene, cam, { passes: ['colour'], textures: model.textures, model: frontMatrix(frontYaw), supersample: 2 });
      setShots(s => ({ ...s, [dir]: r.colour }));
      setTimeout(next, 0);
    };
    next();
    return () => {
      cancelled = true;
    };
  }, [model, frontYaw, directions.join(','), d.view.pitch]);
  // round enough that the thumbnails (with their labels) don't overlap; past 8, alternate two rings
  const twoRings = directions.length > 8;
  const perRing = twoRings ? Math.ceil(directions.length / 2) : directions.length;
  const inner = Math.max(twoRings ? 120 : 150, Math.ceil((perRing * (size + 30)) / (2 * Math.PI)));
  const outer = twoRings ? inner + size + 18 : inner;
  const box = outer * 2 + size + 10;
  return html`<div class="model-ring" style=${`width:${box}px;height:${box}px`}>
    ${directions.map((dir, i) => {
      // s at the bottom, e on the right: as the figure would face on screen
      const yaw = ((d.yaws[dir] ?? 0) * Math.PI) / 180;
      const radius = twoRings && i % 2 ? inner : outer;
      const x = box / 2 + Math.sin(yaw) * radius - size / 2;
      const y = box / 2 + Math.cos(yaw) * radius - (size + 14) / 2;
      return html`<button
        class=${`ring-shot ${selected === dir ? 'active' : ''}`}
        style=${`left:${x}px;top:${y}px;width:${size}px;height:${size + 14}px`}
        title=${`${dir}: yaw ${d.yaws[dir]}°`}
        onClick=${() => onSelect(dir)}
      >
        <canvas ref=${c => c && shots[dir] && paint(c, shots[dir])} width=${size} height=${size}></canvas>
        <span>${dir}</span>
      </button>`;
    })}
    ${drawn.map(m => {
      // where the audit found the still was drawn, inside the ring
      const r = (twoRings ? inner : outer) - size / 2 - 16;
      const yaw = (m.yaw * Math.PI) / 180;
      return html`<span
        class=${`ring-drawn ${m.off ? 'off' : ''}`}
        style=${`left:${box / 2 + Math.sin(yaw) * r}px;top:${box / 2 + Math.cos(yaw) * r}px`}
        title=${`${m.key} was drawn at ${Math.round(m.yaw)}°, ${Math.round(m.pitch)}° down (${m.source})`}
        >${m.label}</span
      >`;
    })}
    <div class="ring-centre muted">pitch ${d.view.pitch}°<br />${d.view.mode}${drawn.length ? html`<br /><span title="Where each still was really drawn (the audit)">● drawn at</span>` : ''}</div>
  </div>`;
}

// -----------------------------------------------------------------------------
// The lit preview: the light follows the mouse
// -----------------------------------------------------------------------------

function LitPreview({ model, d, frontYaw, direction }) {
  const canvas = useRef();
  const [light, setLight] = useState(d.light);
  const size = 200;
  useEffect(() => {
    if (!model) return;
    const origin = { x: size / 2, y: size * 0.8 };
    const yaw = d.yaws[direction] ?? 0;
    const scale = fitScale(scenePoints(model.scene, frontMatrix(frontYaw)), [{ pitch: d.view.pitch, yaw }], { width: size, height: size, origin, fill: 0.85 });
    const cam = viewCamera({ ...d.view, yaw, width: size, height: size, scale, origin, radius: model.radius });
    const r = render(model.scene, cam, { passes: ['lit'], textures: model.textures, model: frontMatrix(frontYaw), supersample: 2, light: { direction: light } });
    paint(canvas.current, r.lit);
  }, [model, frontYaw, direction, light, d.view.pitch]);
  const move = e => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const y = 1 - ((e.clientY - rect.top) / rect.height) * 2;
    const z = Math.sqrt(Math.max(0.05, 1 - Math.min(1, x * x + y * y)));
    setLight([x, y, z]);
  };
  return html`<div class="stack">
    <canvas class="checker model-lit" ref=${canvas} width=${size} height=${size} onMouseMove=${move} onMouseLeave=${() => setLight(d.light)} title="Move the mouse over it to move the light"></canvas>
    <span class="muted">${direction}, lit: move the mouse over it to turn the light</span>
  </div>`;
}

// -----------------------------------------------------------------------------
// The fit: the source with the render over it
// -----------------------------------------------------------------------------

function FitCheck({ model, d, frontYaw, fit, onFit, onSave, onAuto, busy }) {
  const canvas = useRef();
  const [mode, setMode] = useState('onion');
  const [alpha, setAlpha] = useState(0.5);
  const [src, setSrc] = useState();
  const [, animation, direction, n] = (fit.frame ? `x/${fit.frame}` : `x/stand/${fit.direction}/1`).split('/');
  const still = d.stills[animation]?.[direction]?.[Number(n) - 1];
  useEffect(() => {
    if (!still) return;
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      setSrc({ img, data: ctx.getImageData(0, 0, img.width, img.height) });
    };
    img.src = still.url;
  }, [still?.url]);
  const [iou, setIou] = useState();
  // where the handles are, in the still's px: the ground point and the top of the render
  const placed = useRef();
  const drag = useRef();
  useEffect(() => {
    if (!model || !src) return;
    const v = frameView(d, fit, src.img);
    const cam = viewCamera({ pitch: v.pitch, yaw: v.yaw, width: v.width, height: v.height, scale: v.scale, origin: v.origin, radius: model.radius });
    const r = render(model.scene, cam, { passes: ['colour'], textures: model.textures, model: frontMatrix(frontYaw), supersample: 2 }).colour;
    const out = new ImageData(src.img.width, src.img.height);
    let both = 0, either = 0;
    for (let i = 0; i < out.width * out.height; i++) {
      const a = src.data.data[i * 4 + 3] > 127;
      const b = r.data[i * 4 + 3] > 127;
      if (a && b) both++;
      if (a || b) either++;
      if (mode === 'difference') {
        if (!a && !b) continue;
        out.data.set(a && b ? [235, 235, 235, 255] : a ? [230, 60, 60, 255] : [60, 110, 235, 255], i * 4);
      } else {
        for (let c = 0; c < 4; c++) out.data[i * 4 + c] = src.data.data[i * 4 + c];
      }
    }
    setIou(either ? both / either : 0);
    const zoom = Math.max(1, Math.floor(360 / Math.max(out.width, out.height)));
    const c = canvas.current;
    c.width = out.width * zoom;
    c.height = out.height * zoom;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = d.render !== 'pixel';
    const tmp = document.createElement('canvas');
    tmp.width = out.width;
    tmp.height = out.height;
    tmp.getContext('2d').putImageData(out, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(tmp, 0, 0, c.width, c.height);
    if (mode === 'onion') {
      const tr = document.createElement('canvas');
      tr.width = r.width;
      tr.height = r.height;
      tr.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(r.data), r.width, r.height), 0, 0);
      ctx.globalAlpha = alpha;
      ctx.drawImage(tr, 0, 0, c.width, c.height);
      ctx.globalAlpha = 1;
    }
    // the handles: a cross on the ground point (drag the figure to move it), a square at the top (drag it, or scroll, to scale)
    let top = v.origin.y;
    find: for (let y = 0; y < r.height; y++) for (let x = 0; x < r.width; x++) if (r.data[(y * r.width + x) * 4 + 3] > 127) {
      top = y;
      break find;
    }
    placed.current = { zoom, origin: v.origin, top };
    const ox = v.origin.x * zoom, oy = v.origin.y * zoom, ty = top * zoom;
    ctx.save();
    ctx.strokeStyle = '#e0457b';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(ox, ty);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(ox - 9, oy);
    ctx.lineTo(ox + 9, oy);
    ctx.moveTo(ox, oy - 9);
    ctx.lineTo(ox, oy + 9);
    ctx.stroke();
    ctx.fillStyle = '#e0457b';
    ctx.fillRect(ox - 5, ty - 5, 10, 10);
    ctx.restore();
  }, [model, src, fit, frontYaw, mode, alpha]);

  const stillAt = e => {
    const rect = e.currentTarget.getBoundingClientRect();
    const k = e.currentTarget.width / rect.width;
    const p = placed.current;
    return { x: ((e.clientX - rect.left) * k) / p.zoom, y: ((e.clientY - rect.top) * k) / p.zoom, p };
  };
  const ws = d.workingScale;
  const r4 = v => Math.round(v * 10000) / 10000;
  const q = v => Math.round(v * 4) / 4;
  const down = e => {
    if (!placed.current) return;
    const { x, y, p } = stillAt(e);
    const onHandle = Math.abs(x - p.origin.x) * p.zoom < 10 && Math.abs(y - p.top) * p.zoom < 10;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = onHandle && p.origin.y - p.top > 2 ? { kind: 'scale', scale: fit.scale, span: p.origin.y - p.top, oy: p.origin.y } : { kind: 'move', x, y, offset: fit.offset };
  };
  const move = e => {
    const g = drag.current;
    if (!g || !(e.buttons & 1)) return;
    const { x, y } = stillAt(e);
    if (g.kind === 'move') onFit({ ...fit, offset: [q(g.offset[0] + (x - g.x) / ws), q(g.offset[1] + (y - g.y) / ws)] });
    else onFit({ ...fit, scale: r4(Math.max(0.01, g.scale * (g.oy - y) / g.span)) });
  };
  const up = () => (drag.current = undefined);
  const wheel = e => {
    e.preventDefault();
    onFit({ ...fit, scale: r4(Math.max(0.01, fit.scale * (e.deltaY < 0 ? 1.02 : 1 / 1.02))) });
  };
  if (!still) return html`<p class="muted">No raw/${animation}/${direction} still to fit to.</p>`;
  const field = (label, key, step, idx) => html`<label class="row">
    <span style="width:64px">${label}</span>
    <input
      type="number"
      step=${step}
      value=${idx === undefined ? fit[key] : fit[key][idx]}
      onInput=${e => {
        const v = Number(e.target.value);
        if (!Number.isFinite(v)) return;
        onFit(idx === undefined ? { ...fit, [key]: v } : { ...fit, [key]: fit[key].map((o, i) => (i === idx ? v : o)) });
      }}
    />
  </label>`;
  return html`<div class="row" style="align-items:flex-start;gap:16px;flex-wrap:wrap">
    <div class="stack">
      <canvas class="checker fit-canvas" ref=${canvas} onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onWheel=${wheel} title="Drag to move the model; drag the square, or scroll, to scale it about its ground point"></canvas>
      <div class="row">
        <div class="seg">
          <button class=${mode === 'onion' ? 'on' : ''} onClick=${() => setMode('onion')}>Onion skin</button>
          <button class=${mode === 'difference' ? 'on' : ''} onClick=${() => setMode('difference')}>Difference</button>
        </div>
        ${mode === 'onion' && html`<input type="range" min="0" max="1" step="0.05" value=${alpha} onInput=${e => setAlpha(Number(e.target.value))} title="How much of the render shows" />`}
      </div>
      <span class="muted">${mode === 'difference' ? 'red: only the source, blue: only the render, white: both' : 'the render over the source'} · overlap ${iou !== undefined ? `${Math.round(iou * 1000) / 10}%` : '…'}</span>
    </div>
    <div class="stack" style="min-width:220px">
      <div class="muted">Fitted to raw/${animation}/${direction}${fit.source === 'human' ? ', set by hand' : ''}</div>
      ${field('Pitch °', 'pitch', 0.5)} ${field('Turn °', 'yaw', 0.5)} ${field('Scale', 'scale', 0.05)} ${field('Offset x', 'offset', 0.25, 0)} ${field('Offset y', 'offset', 0.25, 1)}
      <div class="row">
        <button class="primary" disabled=${busy} onClick=${onSave}>Save fit</button>
        <button disabled=${busy} onClick=${onAuto} title="Search every view for the best overlap (free)">Fit automatically</button>
      </div>
      <span class="muted">Scale is canvas px per model unit: rendered frames use it, so the model keeps the source's size. On the picture, drag the model to move its ground point (the cross), and drag the square, or scroll, to scale it.</span>
    </div>
  </div>`;
}

// -----------------------------------------------------------------------------
// The box editor
// -----------------------------------------------------------------------------

const NEW_SHAPE = { box: [1, 1, 1], cylinder: [1, 1, 1], sphere: [1, 1, 1] };

function BoxEditor({ d, fit, onSaved, busy, setBusy, setError }) {
  const [shapes, setShapes] = useState(() => d.model?.primitives?.shapes ?? []);
  const [sel, setSel] = useState(0);
  const [src, setSrc] = useState();
  const canvas = useRef();
  const drag = useRef();
  const [, animation, direction, n] = (fit.frame ? `x/${fit.frame}` : `x/stand/${fit.direction}/1`).split('/');
  const still = d.stills[animation]?.[direction]?.[Number(n) - 1];
  useEffect(() => {
    if (!still) return;
    const img = new Image();
    img.onload = () => setSrc(img);
    img.src = still.url;
  }, [still?.url]);
  const zoom = src ? Math.max(1, Math.floor(400 / Math.max(src.width, src.height))) : 1;
  const view = src ? frameView(d, fit, src) : undefined;
  useEffect(() => {
    if (!src || !view) return;
    let cancelled = false;
    (async () => {
      const meshes = shapes.length ? primitiveMeshes(shapes, view) : [];
      const { scene, textures } = await sceneOf(meshes, still.url);
      if (cancelled) return;
      const cam = viewCamera({ ...view });
      const r = meshes.length ? render(scene, cam, { passes: ['colour', 'parts'], textures, supersample: 1 }) : undefined;
      const c = canvas.current;
      c.width = src.width * zoom;
      c.height = src.height * zoom;
      const ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.drawImage(src, 0, 0, c.width, c.height);
      if (r) {
        // shapes over the source: the selected one solid, the rest outlined
        const over = new ImageData(src.width, src.height);
        for (let i = 0; i < src.width * src.height; i++) {
          const part = r.partIds[i];
          if (part < 0) continue;
          const edge = [1, -1, src.width, -src.width].some(o => r.partIds[i + o] !== part);
          if (part === sel) over.data.set(edge ? [255, 200, 0, 255] : [255, 200, 0, 70], i * 4);
          else if (edge) over.data.set([80, 160, 255, 220], i * 4);
        }
        const tmp = document.createElement('canvas');
        tmp.width = src.width;
        tmp.height = src.height;
        tmp.getContext('2d').putImageData(over, 0, 0);
        ctx.drawImage(tmp, 0, 0, c.width, c.height);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [src, shapes, sel, fit, zoom]);

  /** patch: fields, or a function of the shape as it is now (so quick edits don't undo each other) */
  const update = (i, patch) => setShapes(list => list.map((s, j) => (j === i ? { ...s, ...(typeof patch === 'function' ? patch(s) : patch) } : s)));
  const add = type => {
    const [w, hgt, dep] = NEW_SHAPE[type];
    setShapes(list => [...list, { type, position: [0, hgt / 2, 0], size: [w, hgt, dep], rotation: [0, 0, 0] }]);
    setSel(shapes.length);
  };
  const onGround = i => update(i, cur => ({ position: [cur.position[0], round(cur.size[1] / 2, 4), cur.position[2]] }));
  const stackOn = i =>
    setShapes(list => {
      const below = list[i - 1];
      if (!below) return list;
      return list.map((s, j) => (j === i ? { ...s, position: [s.position[0], round(below.position[1] + below.size[1] / 2 + s.size[1] / 2, 4), s.position[2]] } : s));
    });
  /** Drag moves the shape on the ground (screen right and into the screen); with Shift, up and down */
  const down = e => {
    if (!shapes[sel]) return;
    drag.current = { x: e.clientX, y: e.clientY, start: shapes[sel].position, shift: e.shiftKey };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = e => {
    if (!drag.current || !view) return;
    const k = view.scale * zoom;
    const dx = (e.clientX - drag.current.x) / k;
    const dy = (e.clientY - drag.current.y) / k;
    const p = (view.pitch * Math.PI) / 180;
    const y = (view.yaw * Math.PI) / 180;
    const [sx, sy, sz] = drag.current.start;
    if (drag.current.shift) {
      update(sel, { position: [sx, round(sy - dy / Math.max(0.2, Math.cos(p)), 3), sz] });
      return;
    }
    // in the camera's turned frame: right is +x, down the screen is towards the camera (+z)
    const along = dx;
    const towards = dy / Math.max(0.2, Math.sin(p));
    // back into model space (undo the yaw turn)
    const mx = along * Math.cos(y) - towards * Math.sin(y);
    const mz = along * Math.sin(y) + towards * Math.cos(y);
    update(sel, { position: [round(sx + mx, 3), sy, round(sz + mz, 3)] });
  };
  const up = () => (drag.current = undefined);
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const res = await api(`assets/${encodeURIComponent(d.asset.id)}/model`, {
        method: 'POST',
        body: { primitives: { shapes, texture: { frame: `${animation}/${direction}/${n}`, pitch: fit.pitch, yaw: view.yaw, scale: fit.scale, offset: fit.offset } } },
      });
      onSaved(res, `Saved ${shapes.length} shape(s) as the model, textured from raw/${animation}/${direction}.`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  if (!still) return html`<p class="muted">The box editor places shapes over a still: there's no raw/${animation}/${direction} yet.</p>`;
  const s = shapes[sel];
  const vec = (key, i, step) => html`<input type="number" step=${step} value=${s[key][i]} onInput=${e => {
    const v = Number(e.target.value);
    if (Number.isFinite(v)) update(sel, cur => ({ [key]: cur[key].map((o, j) => (j === i ? v : o)) }));
  }} />`;
  return html`<div class="row" style="align-items:flex-start;gap:16px;flex-wrap:wrap">
    <div class="stack">
      <canvas class="checker model-boxes" ref=${canvas} onPointerDown=${down} onPointerMove=${move} onPointerUp=${up}></canvas>
      <span class="muted">Drag to move the selected shape over the ground; Shift-drag to raise or lower it. Seen at the fitted view of raw/${animation}/${direction}.</span>
    </div>
    <div class="stack" style="min-width:280px">
      <div class="row">
        <button onClick=${() => add('box')}>+ Box</button>
        <button onClick=${() => add('cylinder')}>+ Cylinder</button>
        <button onClick=${() => add('sphere')}>+ Sphere</button>
      </div>
      <div class="stack model-shapes">
        ${shapes.map((x, i) => html`<button class=${i === sel ? 'active' : ''} onClick=${() => setSel(i)}>${i + 1}. ${x.name || x.type}</button>`)}
      </div>
      ${s &&
      html`<div class="stack">
        <label class="row"><span style="width:70px">Name</span><input value=${s.name ?? ''} onInput=${e => update(sel, { name: e.target.value || undefined })} /></label>
        <div class="row"><span style="width:70px">Position</span>${vec('position', 0, 0.05)}${vec('position', 1, 0.05)}${vec('position', 2, 0.05)}</div>
        <div class="row"><span style="width:70px">Size</span>${vec('size', 0, 0.05)}${vec('size', 1, 0.05)}${vec('size', 2, 0.05)}</div>
        <div class="row"><span style="width:70px">Turn °</span>${vec('rotation', 0, 5)}${vec('rotation', 1, 5)}${vec('rotation', 2, 5)}</div>
        <label class="row"><span style="width:70px">Unseen</span><input type="color" value=${s.colour ?? '#9e9e9e'} onInput=${e => update(sel, { colour: e.target.value })} title="The colour of faces the source never showed" /></label>
        <div class="row">
          <button onClick=${() => onGround(sel)} title="Stand it on the ground">On the ground</button>
          <button disabled=${sel === 0} onClick=${() => stackOn(sel)} title="Stand it on the shape before it">On the one before</button>
          <button onClick=${() => (setShapes(list => [...list, { ...s, position: [s.position[0] + 0.2, s.position[1], s.position[2]] }]), setSel(shapes.length))}>Duplicate</button>
          <button onClick=${() => (setShapes(list => list.filter((_, j) => j !== sel)), setSel(Math.max(0, sel - 1)))}>Delete</button>
        </div>
      </div>`}
      <button class="primary" disabled=${busy || !shapes.length} onClick=${save}>Save as the model</button>
      <span class="muted">Units are the model's: 1 is ${round(fit.scale, 2)} canvas px. The source is projected onto the shapes as their texture; faces it never showed take their colour.</span>
    </div>
  </div>`;
}

// -----------------------------------------------------------------------------
// The page
// -----------------------------------------------------------------------------

export function ModelPage({ assetId, request, onSubmitted }) {
  const [d, setD] = useState();
  const [error, setError] = useState();
  const [message, setMessage] = useState();
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState();
  const [front, setFront] = useState(0);
  const [fit, setFit] = useState();
  const [ringSet, setRingSet] = useState('asset');
  const [selected, setSelected] = useState('s');
  const [game, setGame] = useState(false);
  const [renderOpts, setRenderOpts] = useState({ preset: 'asset', animation: 'stand', output: '' });
  const [note, setNote] = useState('');
  const [tab, setTab] = useState('fit');
  const id = encodeURIComponent(assetId);

  const take = (data, msg) => {
    setD(data);
    setFront(data.model?.front?.yaw ?? 0);
    const dir = data.asset.directions.includes('s') ? 's' : data.asset.directions[0];
    const guess = { direction: dir, pitch: data.view.pitch, yaw: 0, scale: data.model?.fit?.scale ?? Math.round((data.asset.canvas.height / 3) * 100) / 100, offset: [0, 0], iou: 0, frame: `stand/${dir}/1` };
    setFit(data.model?.fit ?? guess);
    if (msg) setMessage(msg);
    if (data.warnings?.length) setMessage(html`${msg ?? ''}${data.warnings.map(w => html`<div class="warn-text">${w}</div>`)}`);
  };
  const load = async () => {
    try {
      take(await api(`assets/${id}/model`));
    } catch (e) {
      setError(e.message);
    }
  };
  useEffect(() => {
    load();
  }, [assetId]);
  useEffect(() => {
    if (!d?.glb) return setModel(undefined);
    let live = true;
    loadModel(d.glb)
      .then(m => live && setModel(m))
      .catch(e => setError(`Couldn't read the model: ${e.message}`));
    return () => {
      live = false;
    };
  }, [d?.glb]);

  const ringDirections = useMemo(() => {
    if (!d) return [];
    if (ringSet === 'asset') return d.asset.directions.filter(x => d.yaws[x] !== null);
    return d.presets[ringSet] ?? [];
  }, [d, ringSet]);
  const yawsAll = useMemo(() => {
    if (!d) return {};
    const out = { ...d.yaws };
    for (const list of Object.values(d.presets)) for (const name of list) if (out[name] === undefined) out[name] = presetYaw(name);
    return out;
  }, [d]);

  const post = async (path, body, msg) => {
    setBusy(true);
    setError(undefined);
    setMessage(undefined);
    try {
      take(await api(`assets/${id}/model${path}`, { method: 'POST', body }), msg);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const renderDirections = async () => {
    const directions = renderOpts.preset === 'asset' ? undefined : renderOpts.preset;
    await post('/render', { animation: renderOpts.animation || 'stand', ...(directions ? { directions } : {}), ...(renderOpts.output ? { output: renderOpts.output } : {}), ...(renderOpts.engine ? { engine: renderOpts.engine } : {}) }, html`Rendered and normalised ${renderOpts.animation || 'stand'}. <a href=${`#/asset/${id}`}>See the frames</a>.`);
  };
  const queueRedraw = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const animation = renderOpts.animation || 'stand';
      const preset = renderOpts.preset === 'asset' ? '' : ` with directionPreset ${renderOpts.preset}`;
      const t = await api('tasks', {
        method: 'POST',
        body: {
          kind: 'regenerate',
          title: `Redraw ${animation} of ${assetId} from its model`,
          assetId,
          scope: { stage: 'raw', animation },
          instructions: `Render ${animation} from the model and redraw each direction in the asset's style: generate_rotation { method: 'model', animation: '${animation}'${preset}, model: { output: 'redraw' } }. Check the warnings for redraws whose outline strayed from the render, then normalise_frames and qa_report.`,
          status: 'queued',
        },
      });
      setMessage(html`Queued for Claude: <a href=${`#/task/${t.id}`}>${t.title}</a>. A redraw is paid: one edit a direction.`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const submit = async () => {
    setBusy(true);
    try {
      await api(`requests/${request.id}`, { method: 'POST', body: { note: note || undefined } });
      onSubmitted?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (error && !d) return html`<p class="error-box">${error}</p>`;
  if (!d || !fit) return html`<p class="muted">Loading…</p>`;
  const rec = d.model;
  const dyn = { ...d, yaws: yawsAll };
  const drawnMarks = Object.entries(d.drawnAt ?? {}).map(([key, v]) => {
    const [anim, dir] = key.split('/');
    const off = Math.abs(wrap(v.yaw - (d.yaws[dir] ?? 0))) > (d.drawnOff ?? 22.5);
    return { key, yaw: v.yaw, pitch: v.pitch, source: v.source, off, label: anim === 'stand' ? dir : key };
  });
  return html`
    ${!request &&
    html`<div class="row" style="justify-content:space-between;margin-bottom:8px">
      <div class="row">
        <a class="back" href=${`#/asset/${id}`} title="Back to the asset" aria-label="Back to the asset">‹</a>
        <h1 style="margin:0">Model: ${assetId}</h1>
      </div>
      <span class="muted">${rec ? `${rec.source} · ${rec.file}` : 'no model yet'}</span>
    </div>`}
    <p class="muted" style="margin-top:0">
      ${assetId}'s camera looks down ${d.view.pitch}° (${d.view.mode}), from ${d.camera?.source === 'asset' ? 'its own camera (asset.view)' : d.camera?.source === 'kind' ? `the camera for ${d.camera.kind} assets (style.views.byKind.${d.camera.kind})` : "the game's default camera (style.views.default)"}${d.camera?.pitchFrom === 'projection' ? ', its pitch from the projection' : ''}. Everything here is free and saved at once; renders and fits are the same pixels the tools make.
    </p>
    ${message && html`<div class="notice">${message}</div>`}
    ${error && html`<p class="error-box">${error}</p>`}
    ${!rec &&
    html`<div class="notice">
      No 3D model yet. Ask Claude to make one with generate_model (paid: about $0.30 on fal, or 4 Ludo credits), or build one from boxes below (free).
    </div>`}
    ${rec &&
    html`<div class="row" style="align-items:flex-start;gap:16px;flex-wrap:wrap">
      <div class="card stack">
        ${d.glb && html`<${OrbitView} glbUrl=${d.glb} frontYaw=${front} view=${d.view} gameYaw=${yawsAll[selected] ?? 0} game=${game} />`}
        <div class="row">
          <div class="seg">
            <button class=${!game ? 'on' : ''} onClick=${() => setGame(false)}>Orbit</button>
            <button class=${game ? 'on' : ''} onClick=${() => setGame(true)} title="The game's camera, at the selected direction">Game view</button>
          </div>
          <span class="muted">${game ? `${selected}, pitch ${d.view.pitch}°` : 'drag to orbit, scroll to zoom'}</span>
        </div>
        <div class="stack">
          <label class="row">
            <span style="width:60px">Front</span>
            <input type="range" min="-180" max="180" step="1" value=${front} onInput=${e => setFront(Number(e.target.value))} />
            <input type="number" style="width:70px" value=${front} onInput=${e => Number.isFinite(Number(e.target.value)) && setFront(Number(e.target.value))} />°
          </label>
          <div class="row">
            ${[-90, 90, 180].map(q => html`<button onClick=${() => setFront(wrap(front + q))}>${q > 0 ? '+' : ''}${q}°</button>`)}
            <button class="primary" disabled=${busy || front === rec.front.yaw} onClick=${() => post('', { front: { yaw: front } }, `The model's front is turned ${front}°.`)}>Save front</button>
          </div>
          <span class="muted">Turn it until the ring's s shows its front: ${rec.front.source === 'human' ? 'set by hand' : rec.front.source === 'fit' ? 'set by the fit' : 'as it came'}.</span>
        </div>
      </div>
      <div class="card stack">
        <div class="row" style="justify-content:space-between">
          <strong>Every direction</strong>
          <select value=${ringSet} onChange=${e => setRingSet(e.target.value)}>
            <option value="asset">The asset's (${d.asset.directions.length})</option>
            <option value="compass-16">compass-16</option>
            <option value="yaw-32">yaw-32</option>
          </select>
        </div>
        <${DirectionRing} model=${model} d=${dyn} frontYaw=${front} directions=${ringDirections} selected=${selected} onSelect=${setSelected} drawn=${drawnMarks} />
      </div>
      <div class="card"><${LitPreview} model=${model} d=${dyn} frontYaw=${front} direction=${selected} /></div>
      ${rec.rig && html`<${RigCard} d=${d} key=${rec.rig.file} onChange=${r => (setD(r), setMessage(`Kept ${r.kept}${r.dropped.length ? `; ${r.dropped.join(", ")} left the list` : ""}.`))} />`}
    </div>`}
    <div class="seg" style="margin:16px 0 8px">
      ${rec && html`<button class=${tab === 'fit' ? 'on' : ''} onClick=${() => setTab('fit')}>Fit</button>`}
      ${rec && html`<button class=${tab === 'render' ? 'on' : ''} onClick=${() => setTab('render')}>Render directions</button>`}
      ${rec && html`<button class=${tab === 'report' ? 'on' : ''} onClick=${() => setTab('report')}>Report card</button>`}
      ${rec && html`<button class=${tab === 'texture' ? 'on' : ''} onClick=${() => setTab('texture')}>Texture</button>`}
      <button class=${tab === 'boxes' || !rec ? 'on' : ''} onClick=${() => setTab('boxes')}>Box editor</button>
    </div>
    ${rec && tab === 'fit' &&
    html`<div class="card">
      <${FitCheck}
        model=${model}
        d=${d}
        frontYaw=${front}
        fit=${fit}
        busy=${busy}
        onFit=${setFit}
        onSave=${() => post('', { fit: { ...fit, source: undefined, iou: undefined } }, 'Saved the fit.')}
        onAuto=${() => post('/fit', { direction: fit.direction }, 'Fitted automatically.')}
      />
    </div>`}
    ${rec && tab === 'render' &&
    html`<div class="card stack">
      <div class="row">
        <label class="row">Directions
          <select value=${renderOpts.preset} onChange=${e => setRenderOpts({ ...renderOpts, preset: e.target.value })}>
            <option value="asset">the asset's (${d.asset.directions.join(' ')})</option>
            <option value="compass-8">compass-8</option>
            <option value="compass-16">compass-16</option>
            <option value="yaw-32">yaw-32</option>
          </select>
        </label>
        <label class="row">Animation <input style="width:90px" value=${renderOpts.animation} onInput=${e => setRenderOpts({ ...renderOpts, animation: e.target.value })} /></label>
        <label class="row">Output
          <select value=${renderOpts.output} onChange=${e => setRenderOpts({ ...renderOpts, output: e.target.value })}>
            <option value="">default (${d.render === 'pixel' ? 'pixel' : 'direct'})</option>
            <option value="direct">direct: the render</option>
            <option value="pixel">pixel: pixelated, on the palette</option>
          </select>
        </label>
        <label class="row" title=${d.engine?.blender ? 'Blender lights the model with Cycles and casts its own soft shadow' : 'Blender isn\'t installed or won\'t run (see Setup, Optional extras)'}>Engine
          <select value=${renderOpts.engine ?? ''} onChange=${e => setRenderOpts({ ...renderOpts, engine: e.target.value })}>
            <option value="">default (${d.engine?.name ?? 'builtin'})</option>
            <option value="builtin">built-in</option>
            <option value="blender" disabled=${!d.engine?.blender}>Blender${d.engine?.blender ? '' : ' (not found)'}</option>
          </select>
        </label>
      </div>
      <div class="row">
        <button class="primary" disabled=${busy} onClick=${renderDirections}>Render directions</button>
        <button disabled=${busy} onClick=${queueRedraw} title="Paid: Claude redraws each render in the asset's style">Redraw…</button>
      </div>
      <span class="muted">
        Rendering writes raw frames (one scale for every direction, the model's ground point on the pivot) and normalises them, free, with the model's shadow beside each for drop_shadow { shape: 'model' }${d.shadows?.length ? ` (shadows rendered for ${d.shadows.join(', ')})` : ''}. A preset replaces the asset's directions; east-facing ones are flipped if the asset flips. Redraw queues a task for Claude, since redraws are paid.
      </span>
      ${Object.keys(d.rendered).length > 0 &&
      html`<div class="muted">Rendered: ${Object.entries(d.rendered).map(([a, r]) => `${a} (${r.output}, ${r.directions.length} directions, ${round(r.scale, 2)} px a unit)`).join('; ')}</div>`}
    </div>`}
    ${rec && tab === 'report' && html`<div class="card"><${ModelReport} d=${d} onData=${r => take(r)} /></div>`}
    ${rec && tab === 'texture' && html`<div class="card"><${TexturePaint} model=${model} d=${dyn} frontYaw=${front} direction=${selected} onApplied=${r => take(r, 'The texture is changed; the old model is in the history.')} /></div>`}
    ${(tab === 'boxes' || !rec) &&
    html`<div class="card">
      <${BoxEditor} d=${d} fit=${fit} busy=${busy} setBusy=${setBusy} setError=${setError} onSaved=${(data, msg) => (take(data, msg), setTab('fit'))} />
    </div>`}
    ${request &&
    html`<div class="card stack" style="margin-top:16px">
      <textarea placeholder="A note for Claude (optional)" value=${note} onInput=${e => setNote(e.target.value)}></textarea>
      <div class="row"><button class="primary" disabled=${busy || request.status !== 'pending'} onClick=${submit}>Done</button><span class="muted">Your edits are already saved; Done tells Claude.</span></div>
    </div>`}
  `;
}

/** One candidate clip playing, small, with a Keep button */
function Candidate({ assetId, clip, dir, onKeep, busy }) {
  const [imgs, setImgs] = useState();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    api(`assets/${encodeURIComponent(assetId)}/model/pose`, { method: 'POST', body: { clip: clip.name, direction: dir, count: 10, size: 120 } }).then(
      async r => {
        const list = await Promise.all(r.frames.map(src => new Promise(res => { const i = new Image(); i.onload = () => res(i); i.src = src; })));
        if (live) setImgs(list);
      },
      () => {}
    );
    return () => {
      live = false;
    };
  }, [clip.name, dir]);
  useEffect(() => {
    const t = setInterval(() => setTick(x => x + 1), 100);
    return () => clearInterval(t);
  }, []);
  return html`<div class="stack candidate-clip">
    <canvas class="checker" width="120" height="120" ref=${c => {
      if (!c || !imgs?.length) return;
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, 120, 120);
      ctx.drawImage(imgs[tick % imgs.length], 0, 0);
    }}></canvas>
    <span class="mono">${clip.name}</span>
    <button disabled=${busy} onClick=${() => onKeep(clip.name)}>Keep</button>
  </div>`;
}

/** A prompted clip's candidates side by side (Phase 18): keep one, and it takes the call's name */
function Candidates({ d, dir, onKept }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState();
  const groups = Object.values(
    d.model.rig.clips.reduce((acc, c) => {
      if (c.genId) (acc[c.genId] ??= []).push(c);
      return acc;
    }, {})
  ).filter(g => g.length > 1);
  if (!groups.length) return null;
  const keep = async name => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api(`assets/${encodeURIComponent(d.asset.id)}/model/clips`, { method: 'POST', body: { keep: name } });
      onKept(r);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return html`<div class="stack">
    ${groups.map(g => html`<div class="stack">
      <strong>${g.length} candidates${g[0].prompt ? `: "${g[0].prompt}"` : ''}</strong>
      <div class="row" style="flex-wrap:wrap;gap:10px">${g.map(c => html`<${Candidate} assetId=${d.asset.id} clip=${c} dir=${dir} busy=${busy} onKeep=${keep} />`)}</div>
    </div>`)}
    ${error && html`<span class="error-box">${error}</span>`}
    <span class="muted">Keep one: it takes the name Claude gave the clip, and the others leave the list (their files stay).</span>
  </div>`;
}

/** The rigged model (Phase 9): its rig, and any library motion or clip playing on it */
function RigCard({ d, onChange }) {
  const rig = d.model.rig;
  const [motions, setMotions] = useState([]);
  const [what, setWhat] = useState(rig.clips[0] ? `clip:${rig.clips[0].name}` : '');
  const [dir, setDir] = useState('se');
  const [shots, setShots] = useState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState();
  const [tick, setTick] = useState(0);
  const [front, setFront] = useState(rig.front?.yaw ?? 0);
  const [saved, setSaved] = useState(rig.front);
  const [rev, setRev] = useState(0);
  const saveFront = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api(`assets/${encodeURIComponent(d.asset.id)}/model`, { method: 'POST', body: { rigFront: { yaw: front } } });
      setSaved(r.model?.rig?.front ?? { yaw: front, source: 'human' });
      setRev(x => x + 1);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!rig.humanoid) return;
    api('motions').then(r => {
      setMotions(r.motions);
      if (!what && r.motions[0]) setWhat(`motion:${r.motions[0].id}`);
    }, () => {});
  }, []);
  useEffect(() => {
    if (!what) return;
    let live = true;
    setBusy(true);
    setError(undefined);
    const [kind, name] = [what.slice(0, what.indexOf(':')), what.slice(what.indexOf(':') + 1)];
    api(`assets/${encodeURIComponent(d.asset.id)}/model/pose`, { method: 'POST', body: { [kind]: name, direction: dir, count: 12 } })
      .then(async r => {
        const imgs = await Promise.all(r.frames.map(src => new Promise(res => { const i = new Image(); i.onload = () => res(i); i.src = src; })));
        if (live) setShots({ imgs, fps: r.fps });
      }, e => live && setError(e.message))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [what, dir, rev]);
  useEffect(() => {
    if (!shots) return;
    const t = setInterval(() => setTick(x => x + 1), 1000 / Math.min(24, shots.fps || 10));
    return () => clearInterval(t);
  }, [shots]);
  return html`<div class="card stack">
    <strong>Rig</strong>
    <span class="muted">${rig.source}, ${rig.joints} joints, ${rig.type}${rig.humanoid ? ': library motions play on it' : ': play its clips'}</span>
    <div class="row" title="The rigged mesh is turned by its own front, not the model's: riggers hand back their own mesh">
      Rig front <input type="number" style="width:70px" step="90" value=${front} onInput=${e => setFront(Number(e.target.value))} />°
      <span class="muted">${saved ? (saved.source === 'human' ? 'set by hand' : 'measured') : 'measured when first shown'}</span>
      <button disabled=${busy || front === (saved?.yaw ?? 0)} onClick=${saveFront}>Save</button>
    </div>
    <div class="row">
      <select value=${what} onChange=${e => setWhat(e.target.value)}>
        ${rig.clips.length > 0 && html`<optgroup label="Its clips">${rig.clips.map(c => html`<option value=${`clip:${c.name}`}>${c.name}</option>`)}</optgroup>`}
        ${motions.length > 0 && html`<optgroup label="Library motions">${motions.map(m => html`<option value=${`motion:${m.id}`}>${m.id}</option>`)}</optgroup>`}
      </select>
      <select value=${dir} onChange=${e => setDir(e.target.value)}>${Object.keys(COMPASS).map(x => html`<option value=${x}>${x}</option>`)}</select>
    </div>
    <canvas class="checker" width="200" height="200" ref=${c => {
      if (!c || !shots?.imgs.length) return;
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, 200, 200);
      ctx.drawImage(shots.imgs[tick % shots.imgs.length], 0, 0);
    }}></canvas>
    ${busy && html`<span class="muted">Rendering…</span>`}
    ${error && html`<span class="error-box">${error}</span>`}
    <${Candidates} d=${d} dir=${dir} onKept=${r => (setWhat(`clip:${r.kept}`), onChange?.(r))} />
    ${!rig.clips.length && !rig.humanoid && html`<span class="muted">No clips yet: ask Claude for some (model_clip, Ludo's presets or a prompt).</span>`}
    <span class="muted">animate_from_model renders these into frames (free), or hands them to Ludo or PixelLab.</span>
  </div>`;
}

/** A preset name's yaw, the way the server names them */
function presetYaw(name) {
  const m = /^y(\d{3})$/.exec(name);
  if (m) {
    const deg = Number(m[1]);
    const step = Math.round(deg / 11.25);
    const named = `y${String(Math.round(step * 11.25) % 360).padStart(3, '0')}`;
    return wrap(named === name ? step * 11.25 : deg);
  }
  const C16 = ['s', 'ssw', 'sw', 'wsw', 'w', 'wnw', 'nw', 'nnw', 'n', 'nne', 'ne', 'ene', 'e', 'ese', 'se', 'sse'];
  const i = C16.indexOf(name);
  return i >= 0 ? wrap(-i * 22.5) : 0;
}

/** The Asset page's Model card */
export function ModelCard({ assetId }) {
  const [d, setD] = useState();
  useEffect(() => {
    api(`assets/${encodeURIComponent(assetId)}/model`).then(setD, () => {});
  }, [assetId]);
  if (!d) return null;
  const rec = d.model;
  return html`<div class="card stack">
    <div class="row" style="justify-content:space-between">
      <strong>Model</strong>
      <a class="button" href=${`#/studio/model/${encodeURIComponent(assetId)}`}>Open</a>
    </div>
    ${rec
      ? html`<span class="muted">${rec.source}, front ${rec.front.yaw}°${rec.fit ? `, fitted to ${rec.fit.direction} (IoU ${rec.fit.iou}, pitch ${rec.fit.pitch}°)` : ', not fitted yet'}</span>`
      : html`<span class="muted">None yet: generate_model through Claude, or boxes on the Model page.</span>`}
  </div>`;
}
