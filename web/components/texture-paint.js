// Painting on a model's render to change its texture (SPEC §12 Phase 14): the
// brush marks pixels of the lit render, the renderer says which texels each
// shows (its uvs), and the server recolours those texels: to a colour, to one
// picked on the model, or to the fitted still's own colours. Free; the old
// model stays in the asset's history.
import { useEffect, useRef, useState } from 'preact/hooks';
import { html, api } from './core.js';
import { fitScale, viewCamera } from '/render/camera.js';
import { frontMatrix, render, scenePoints } from '/render/raster.js';

const SIZE = 360;

export function TexturePaint({ model, d, frontYaw, direction, onApplied }) {
  const canvas = useRef();
  const shot = useRef();
  const mask = useRef(new Uint8Array(SIZE * SIZE));
  const [painted, setPainted] = useState(0);
  const [brush, setBrush] = useState(10);
  const [tool, setTool] = useState('paint');
  const [mode, setMode] = useState('colour');
  const [colour, setColour] = useState('#c08060');
  const [picked, setPicked] = useState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState();
  const [result, setResult] = useState();
  const textured = !!model?.textures?.some(Boolean);

  const draw = () => {
    const s = shot.current;
    const c = canvas.current;
    if (!s || !c) return;
    const out = new ImageData(new Uint8ClampedArray(s.lit.data), SIZE, SIZE);
    const m = mask.current;
    for (let i = 0; i < m.length; i++) {
      if (!m[i]) continue;
      // the painted area, tinted
      out.data[i * 4] = Math.round(out.data[i * 4] * 0.45 + 255 * 0.55);
      out.data[i * 4 + 1] = Math.round(out.data[i * 4 + 1] * 0.45 + 60 * 0.55);
      out.data[i * 4 + 2] = Math.round(out.data[i * 4 + 2] * 0.45 + 160 * 0.55);
      out.data[i * 4 + 3] = 255;
    }
    c.getContext('2d').putImageData(out, 0, 0);
  };

  useEffect(() => {
    if (!model) return;
    const origin = { x: SIZE / 2, y: SIZE * 0.85 };
    const yaw = d.yaws[direction] ?? 0;
    const scale = fitScale(scenePoints(model.scene, frontMatrix(frontYaw)), [{ pitch: d.view.pitch, yaw }], { width: SIZE, height: SIZE, origin, fill: 0.9 });
    const cam = viewCamera({ ...d.view, yaw, width: SIZE, height: SIZE, scale, origin, radius: model.radius });
    const r = render(model.scene, cam, { passes: ['lit'], textures: model.textures, model: frontMatrix(frontYaw), supersample: 2, light: { direction: d.light }, uvs: true });
    shot.current = { lit: r.lit, uvs: r.uvs };
    mask.current = new Uint8Array(SIZE * SIZE);
    setPainted(0);
    setPicked(undefined);
    draw();
  }, [model, frontYaw, direction, d.view.pitch]);

  const at = e => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: Math.floor(((e.clientX - rect.left) / rect.width) * SIZE), y: Math.floor(((e.clientY - rect.top) / rect.height) * SIZE) };
  };
  const stamp = (x, y) => {
    const uvs = shot.current?.uvs;
    if (!uvs) return;
    const m = mask.current;
    const r = brush;
    let n = 0;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const px = x + dx, py = y + dy;
        if (px < 0 || py < 0 || px >= SIZE || py >= SIZE) continue;
        const i = py * SIZE + px;
        if (!Number.isFinite(uvs[i * 2])) continue;
        m[i] = tool === 'erase' ? 0 : 1;
        n++;
      }
    }
    if (n) {
      setPainted(m.reduce((t, v) => t + v, 0));
      draw();
    }
  };
  const pick = (x, y) => {
    const s = shot.current;
    if (!s) return;
    const sampleAt = [];
    let rgb;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const px = x + dx, py = y + dy;
        if (px < 0 || py < 0 || px >= SIZE || py >= SIZE) continue;
        const i = py * SIZE + px;
        if (!Number.isFinite(s.uvs[i * 2])) continue;
        sampleAt.push(s.uvs[i * 2], s.uvs[i * 2 + 1]);
        rgb ??= [s.lit.data[i * 4], s.lit.data[i * 4 + 1], s.lit.data[i * 4 + 2]];
      }
    }
    if (!sampleAt.length) return;
    setPicked({ sampleAt, css: `rgb(${rgb.join(',')})` });
    setMode('picked');
    setTool('paint');
  };
  const down = e => {
    const p = at(e);
    if (tool === 'pick') return pick(p.x, p.y);
    e.currentTarget.setPointerCapture(e.pointerId);
    stamp(p.x, p.y);
  };
  const move = e => {
    if (tool === 'pick' || !(e.buttons & 1)) return;
    const p = at(e);
    stamp(p.x, p.y);
  };

  /** The painted pixels' texture coordinates, and how many texels a pixel spans (so the strokes leave no gaps on the texture) */
  const strokes = () => {
    const { uvs } = shot.current;
    const m = mask.current;
    const out = [];
    const spans = [];
    const tex = model.textures.find(Boolean);
    for (let i = 0; i < m.length; i++) {
      if (!m[i]) continue;
      out.push(uvs[i * 2], uvs[i * 2 + 1]);
      const j = i + 1;
      if (m[j] && (i + 1) % SIZE && Number.isFinite(uvs[j * 2])) {
        const du = Math.abs(uvs[j * 2] - uvs[i * 2]) * (tex?.width ?? 1024);
        const dv = Math.abs(uvs[j * 2 + 1] - uvs[i * 2 + 1]) * (tex?.height ?? 1024);
        // a jump between two islands of the texture isn't a pixel's span
        if (du + dv < 64) spans.push(Math.hypot(du, dv));
      }
    }
    spans.sort((a, b) => a - b);
    const span = spans[Math.floor(spans.length / 2)] ?? 2;
    return { uvs: out, radius: Math.min(32, Math.max(1, Math.ceil(span / 2) + 1)) };
  };

  const send = async dryRun => {
    setBusy(true);
    setError(undefined);
    try {
      const body = { paint: strokes(), dryRun };
      if (mode === 'colour') body.to = colour;
      else if (mode === 'picked') body.sampleAt = picked.sampleAt;
      else body.fromStill = true;
      const r = await api(`assets/${encodeURIComponent(d.asset.id)}/model/texture`, { method: 'POST', body });
      setResult(r);
      if (!dryRun) onApplied?.(r);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (!textured) return html`<p class="muted">This model has no texture to paint (its colours are on its vertices or materials): change them in the box editor, or make the model again.</p>`;
  return html`<div class="row" style="align-items:flex-start;gap:16px;flex-wrap:wrap">
    <div class="stack">
      <canvas class="checker texture-paint" style=${`width:${SIZE}px;height:${SIZE}px;align-self:flex-start`} ref=${canvas} width=${SIZE} height=${SIZE} onPointerDown=${down} onPointerMove=${move}></canvas>
      <span class="muted">${direction}, from the game's camera: choose another direction on the ring. ${painted ? `${painted} px painted.` : 'Paint the area to change.'}</span>
    </div>
    <div class="stack" style="min-width:240px;max-width:420px">
      <div class="seg">
        <button class=${tool === 'paint' ? 'on' : ''} onClick=${() => setTool('paint')}>Paint</button>
        <button class=${tool === 'erase' ? 'on' : ''} onClick=${() => setTool('erase')}>Erase</button>
        <button class=${tool === 'pick' ? 'on' : ''} onClick=${() => setTool('pick')} title="Click the model to take the colour of its texture there">Pick colour</button>
      </div>
      <label class="row">Brush <input type="range" min="2" max="40" value=${brush} onInput=${e => setBrush(Number(e.target.value))} /> ${brush} px</label>
      <button onClick=${() => ((mask.current = new Uint8Array(SIZE * SIZE)), setPainted(0), draw())}>Clear</button>
      <strong>The painted texels become</strong>
      <label class="row"><input type="radio" name="tex-mode" checked=${mode === 'colour'} onChange=${() => setMode('colour')} /> a colour <input type="color" value=${colour} onInput=${e => ((setColour(e.target.value)), setMode('colour'))} /></label>
      <label class="row"><input type="radio" name="tex-mode" checked=${mode === 'picked'} disabled=${!picked} onChange=${() => setMode('picked')} /> the colour picked on the model ${picked ? html`<span style=${`display:inline-block;width:18px;height:18px;border-radius:4px;background:${picked.css}`}></span>` : html`<span class="muted">(Pick colour first)</span>`}</label>
      <label class="row"><input type="radio" name="tex-mode" checked=${mode === 'still'} disabled=${!d.model?.fit} onChange=${() => setMode('still')} /> the still's own colours${d.model?.fit ? '' : html` <span class="muted">(fit the model first)</span>`}</label>
      <span class="muted">Colours are shaded as the texels were. The still's colours reach only texels it shows, through the fit.</span>
      <div class="row">
        <button disabled=${busy || !painted || (mode === 'picked' && !picked)} onClick=${() => send(true)}>Preview</button>
        <button class="primary" disabled=${busy || !painted || (mode === 'picked' && !picked)} onClick=${() => send(false)}>Apply</button>
      </div>
      ${error && html`<p class="error-box">${error}</p>`}
      ${result && html`<div class="stack">${(result.notes ?? []).map(n => html`<span class="muted">${n}</span>`)}<img src=${result.sheet} style="max-width:100%" alt="The texture before and after" /></div>`}
    </div>
  </div>`;
}
