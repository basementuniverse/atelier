// The export preview: the exported content list loaded through the real
// @basementuniverse packages (content-manager → texture-atlas → sprite) and
// every animation × direction played, as the game will. Used by the export
// widget and the web app's Export page (the Phase 1 "Atlas preview").
import { useEffect, useRef, useState } from 'preact/hooks';
import { html } from './common.js';

const loaded = new Map();

/** Run a package's UMD build once: inline code where we have it, else its URL */
function loadScript(s) {
  if (loaded.has(s.name)) return loaded.get(s.name);
  const p = new Promise((resolve, reject) => {
    const el = document.createElement('script');
    if (s.code) {
      el.textContent = s.code;
      document.head.appendChild(el);
      resolve();
    } else {
      el.src = s.url;
      el.onload = () => resolve();
      el.onerror = () => reject(new Error(`Could not load ${s.name} from ${s.url}`));
      document.head.appendChild(el);
    }
  });
  loaded.set(s.name, p);
  return p;
}

/**
 * bundle: { assetId, scripts: [{ name, code? , url? }], content (items, images as data URLs),
 *           processors: { textureAtlas, sprite }, canvas, pivot, baselineY, pixel, collision? }
 */
export function ExportPlayer({ bundle }) {
  const canvasRef = useRef();
  const [error, setError] = useState();
  // about 160 px tall to start, in whole steps
  const [scale, setScale] = useState(Math.max(1, Math.min(4, Math.round(160 / bundle.canvas.height))));
  const [guides, setGuides] = useState(true);
  const [playing, setPlaying] = useState(true);
  const [count, setCount] = useState(0);
  const opts = useRef({ scale, guides, playing });
  opts.current = { scale, guides, playing };

  useEffect(() => {
    let raf;
    let stopped = false;
    (async () => {
      try {
        for (const s of bundle.scripts) await loadScript(s);
        const CM = window.BasementUniverseContentManager;
        const TA = window.BasementUniverseTextureAtlas;
        const SP = window.BasementUniverseSprite;
        if (!CM || !TA || !SP) throw new Error('The @basementuniverse packages did not load');
        CM.initialise({ processors: { [bundle.processors.textureAtlas]: TA.textureAtlasContentProcessor, [bundle.processors.sprite]: SP.spriteOptionsContentProcessor } });
        await CM.load(bundle.content);
        const options = CM.get(`${bundle.assetId}-sprite`);
        if (!options) throw new Error('Sprite options missing after load');
        const animations = Object.keys(options.animations);
        const directions = options.directions;
        const cells = [];
        for (const animation of animations) {
          for (const direction of directions) {
            const sprite = new SP.Sprite(options);
            sprite.animation = animation;
            sprite.direction = direction;
            sprite.playAnimation();
            cells.push({ animation, direction, sprite });
          }
        }
        setCount(cells.length);
        const collision = CM.get(`${bundle.assetId}-collision`);
        const labelW = 96;
        const gap = 10;
        const head = 18;
        let last = performance.now();
        const frame = now => {
          if (stopped) return;
          const dt = Math.min(0.1, (now - last) / 1000);
          last = now;
          const { scale: s, guides: g, playing: p } = opts.current;
          const c = canvasRef.current;
          if (!c) return;
          const cw = bundle.canvas.width * s;
          const ch = bundle.canvas.height * s;
          c.width = labelW + directions.length * (cw + gap);
          c.height = head + animations.length * (ch + gap);
          const ctx = c.getContext('2d');
          ctx.imageSmoothingEnabled = !bundle.pixel;
          const fg = getComputedStyle(c).color;
          ctx.fillStyle = fg;
          ctx.font = '12px system-ui, sans-serif';
          directions.forEach((d, i) => ctx.fillText(d, labelW + i * (cw + gap), 12));
          animations.forEach((a, j) => ctx.fillText(a, 4, head + j * (ch + gap) + 14));
          for (const cell of cells) {
            const x = labelW + directions.indexOf(cell.direction) * (cw + gap);
            const y = head + animations.indexOf(cell.animation) * (ch + gap);
            if (p) cell.sprite.update(dt);
            cell.sprite.scale = s;
            cell.sprite.position = { x: x + bundle.pivot.x * s, y: y + bundle.pivot.y * s };
            ctx.strokeStyle = 'rgba(128,128,128,0.35)';
            ctx.strokeRect(x + 0.5, y + 0.5, cw - 1, ch - 1);
            cell.sprite.draw(ctx);
            if (g) {
              ctx.fillStyle = 'rgba(229,72,77,0.8)';
              ctx.fillRect(x, y + (bundle.baselineY + 1) * s, cw, 1);
              ctx.fillStyle = 'rgba(0,144,255,0.9)';
              ctx.fillRect(x + (bundle.pivot.x + 0.5) * s - 4, y + (bundle.pivot.y + 0.5) * s, 9, 1);
              ctx.fillRect(x + (bundle.pivot.x + 0.5) * s, y + (bundle.pivot.y + 0.5) * s - 4, 1, 9);
            }
            // an animation's own shape (Phase 19): its direction's, else its own, on its frames; else the asset's
            const own = collision?.animations?.[cell.animation];
            const now = cell.sprite.currentAnimationState?.currentFrame ?? 0;
            const shape = own ? (!own.frames || own.frames.includes(now) ? own.directions?.[cell.direction] ?? own.shape : undefined) : collision?.type ? collision : undefined;
            if (shape && g) {
              const collision = shape;
              const ox = x + bundle.pivot.x * s;
              const oy = y + bundle.pivot.y * s;
              ctx.strokeStyle = 'rgba(0,200,120,0.95)';
              ctx.beginPath();
              if (collision.type === 'rect') ctx.rect(ox + collision.x * s, oy + collision.y * s, collision.width * s, collision.height * s);
              else if (collision.type === 'circle') ctx.arc(ox + collision.x * s, oy + collision.y * s, collision.radius * s, 0, Math.PI * 2);
              else collision.points.forEach((pt, i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, ox + pt.x * s, oy + pt.y * s));
              ctx.closePath();
              ctx.stroke();
            }
            ctx.fillStyle = fg;
          }
          raf = requestAnimationFrame(frame);
        };
        raf = requestAnimationFrame(frame);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => ((stopped = true), cancelAnimationFrame(raf));
  }, [bundle]);

  return html`<div class="export-player">
    <div class="row player-controls">
      <label class="row" style="gap:4px">scale <input type="range" min="1" max="8" value=${scale} onInput=${e => setScale(Number(e.target.value))} aria-label="Scale" /> ${scale}×</label>
      <label class="row" style="gap:4px"><input type="checkbox" checked=${guides} onChange=${e => setGuides(e.target.checked)} /> pivot, baseline${bundle.collision ? ', collision' : ''}</label>
      <button type="button" onClick=${() => setPlaying(p => !p)}>${playing ? 'Pause' : 'Play'}</button>
      <span class="muted">${count ? `${count} sprite(s) through content-manager → texture-atlas → sprite` : 'loading…'}</span>
    </div>
    ${error && html`<p class="error-box">${error}</p>`}
    <div class="export-stage"><canvas ref=${canvasRef}></canvas></div>
    ${bundle.notes?.length > 0 && html`<ul class="muted notes">${bundle.notes.map(n => html`<li>${n}</li>`)}</ul>`}
  </div>`;
}
