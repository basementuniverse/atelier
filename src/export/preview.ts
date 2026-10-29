import fs from 'node:fs';
import path from 'node:path';
import type { Project } from '../core/project.js';
import type { AssetRecord } from '../core/schema.js';
import type { ContentItem } from './export.js';

const PACKAGES = ['content-manager', 'texture-atlas', 'sprite'] as const;

/**
 * Where to load each @basementuniverse UMD build from, in order of preference:
 * 1. the game's own node_modules (exactly what the game will run)
 * 2. ATELIER_GAME_COMPONENTS — a local checkout of the game-components repo
 * 3. unpkg (latest published)
 */
export function resolveScript(project: Project, pkg: string, fromDir: string): string {
  const candidates = [
    path.join(project.root, 'node_modules', '@basementuniverse', pkg, 'build', 'index.js'),
    ...(process.env.ATELIER_GAME_COMPONENTS
      ? [path.join(process.env.ATELIER_GAME_COMPONENTS, pkg, 'build', 'index.js')]
      : []),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return path.relative(fromDir, c).split(path.sep).join('/');
  }
  return `https://unpkg.com/@basementuniverse/${pkg}/build/index.js`;
}

/**
 * A standalone page that loads the exported content list through the real
 * packages and plays every animation × direction. Open it straight from disk.
 */
export function previewHtml(project: Project, asset: AssetRecord, items: ContentItem[], outDir: string): string {
  const config = project.config();
  // Same content list, but the sheet is loaded from next to this file
  const local = items.map(item =>
    item.type === 'image' ? { ...item, args: [`./${asset.id}.png`] } : item
  );
  const scripts = PACKAGES.map(p => `<script src="${resolveScript(project, p, outDir)}"></script>`).join('\n    ');
  const p = config.export.processors;
  // pixel art is enlarged with hard edges; painted styles are smoothed
  const smooth = project.styleGuide().render !== 'pixel';
  const rendering = smooth ? 'auto' : 'pixelated';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${asset.id} · Atelier preview</title>
    <style>
      :root { color-scheme: light dark; --bg: #f4f4f2; --fg: #1d1d1b; --muted: #6b6b66; --cell: #e6e6e1; }
      @media (prefers-color-scheme: dark) { :root { --bg: #18181a; --fg: #ececea; --muted: #9a9a96; --cell: #26262a; } }
      body { margin: 0; padding: 16px; background: var(--bg); color: var(--fg); font: 14px/1.4 system-ui, sans-serif; }
      h1 { font-size: 18px; margin: 0 0 4px; }
      .meta { color: var(--muted); margin-bottom: 12px; }
      .controls { display: flex; gap: 12px; align-items: center; margin-bottom: 12px; flex-wrap: wrap; }
      canvas { image-rendering: ${rendering}; background: var(--cell); border-radius: 6px; max-width: 100%; }
      #error { color: #e5484d; white-space: pre-wrap; }
      img.sheet { image-rendering: ${rendering}; background: var(--cell); margin-top: 16px; max-width: 100%; }
    </style>
    ${scripts}
  </head>
  <body>
    <h1>${asset.id}</h1>
    <div class="meta">${asset.canvas.width}×${asset.canvas.height} · pivot (${asset.pivot.x}, ${asset.pivot.y}) · loaded through content-manager → texture-atlas → sprite</div>
    <div class="controls">
      <label>Scale <input id="scale" type="range" min="1" max="8" value="3" /></label>
      <label><input id="guides" type="checkbox" checked /> pivot &amp; baseline</label>
      <label><input id="playing" type="checkbox" checked /> play</label>
      ${asset.collision ? '<label><input id="collision" type="checkbox" checked /> collision</label>' : ''}
    </div>
    <div id="error"></div>
    <canvas id="stage"></canvas>
    <div><img class="sheet" src="./${asset.id}.png" alt="sheet" /></div>
    <script>
      const CONTENT = ${JSON.stringify(local)};
      const ASSET = ${JSON.stringify({ id: asset.id, canvas: asset.canvas, pivot: asset.pivot, baselineY: asset.baselineY })};
      const result = (window.__atelierPreview = { ok: false, sprites: 0, error: null });

      (async () => {
        try {
          const CM = window.BasementUniverseContentManager;
          const TA = window.BasementUniverseTextureAtlas;
          const SP = window.BasementUniverseSprite;
          if (!CM || !TA || !SP) throw new Error('Could not load the @basementuniverse packages (check the script paths in this file)');
          CM.initialise({
            processors: {
              ${JSON.stringify(p.textureAtlas)}: TA.textureAtlasContentProcessor,
              ${JSON.stringify(p.sprite)}: SP.spriteOptionsContentProcessor,
            },
          });
          await CM.load(CONTENT);
          const options = CM.get(${JSON.stringify(`${asset.id}-sprite`)});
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
          result.sprites = cells.length;

          const canvas = document.getElementById('stage');
          const ctx = canvas.getContext('2d');
          const scaleInput = document.getElementById('scale');
          const guides = document.getElementById('guides');
          const playing = document.getElementById('playing');
          const showCollision = document.getElementById('collision');
          // loaded like the game would: <id>-collision, relative to the sprite's origin
          const collision = CM.get(${JSON.stringify(`${asset.id}-collision`)});
          const labelW = 120, gap = 12, rowLabel = 18;

          let last = performance.now();
          function frame(now) {
            const dt = Math.min(0.1, (now - last) / 1000);
            last = now;
            const s = Number(scaleInput.value);
            const cw = ASSET.canvas.width * s, ch = ASSET.canvas.height * s;
            canvas.width = labelW + directions.length * (cw + gap);
            canvas.height = rowLabel + animations.length * (ch + gap);
            ctx.imageSmoothingEnabled = ${smooth};
            ctx.fillStyle = getComputedStyle(document.body).color;
            ctx.font = '12px system-ui, sans-serif';
            directions.forEach((d, i) => ctx.fillText(d, labelW + i * (cw + gap), 12));
            animations.forEach((a, j) => ctx.fillText(a, 4, rowLabel + j * (ch + gap) + 14));
            for (const cell of cells) {
              const x = labelW + directions.indexOf(cell.direction) * (cw + gap);
              const y = rowLabel + animations.indexOf(cell.animation) * (ch + gap);
              if (playing.checked) cell.sprite.update(dt);
              cell.sprite.scale = s;
              cell.sprite.position = { x: x + ASSET.pivot.x * s, y: y + ASSET.pivot.y * s };
              ctx.strokeStyle = 'rgba(128,128,128,0.35)';
              ctx.strokeRect(x + 0.5, y + 0.5, cw - 1, ch - 1);
              cell.sprite.draw(ctx);
              if (guides.checked) {
                ctx.fillStyle = 'rgba(229,72,77,0.8)';
                ctx.fillRect(x, y + (ASSET.baselineY + 1) * s, cw, 1);
                ctx.fillStyle = 'rgba(0,144,255,0.9)';
                ctx.fillRect(x + (ASSET.pivot.x + 0.5) * s - 4, y + (ASSET.pivot.y + 0.5) * s, 9, 1);
                ctx.fillRect(x + (ASSET.pivot.x + 0.5) * s, y + (ASSET.pivot.y + 0.5) * s - 4, 1, 9);
              }
              if (collision && showCollision?.checked) {
                const ox = x + ASSET.pivot.x * s, oy = y + ASSET.pivot.y * s;
                ctx.strokeStyle = 'rgba(0,200,120,0.95)';
                ctx.fillStyle = 'rgba(0,200,120,0.2)';
                ctx.beginPath();
                if (collision.type === 'rect') ctx.rect(ox + collision.x * s, oy + collision.y * s, collision.width * s, collision.height * s);
                else if (collision.type === 'circle') ctx.arc(ox + collision.x * s, oy + collision.y * s, collision.radius * s, 0, Math.PI * 2);
                else collision.points.forEach((pt, i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, ox + pt.x * s, oy + pt.y * s));
                ctx.closePath();
                ctx.fill();
                ctx.stroke();
              }
              ctx.fillStyle = getComputedStyle(document.body).color;
            }
            requestAnimationFrame(frame);
          }
          requestAnimationFrame(frame);
          result.ok = true;
        } catch (e) {
          result.error = String(e && e.stack || e);
          document.getElementById('error').textContent = result.error;
          console.error(e);
        }
      })();
    </script>
  </body>
</html>
`;
}
