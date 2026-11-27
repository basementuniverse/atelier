import fs from 'node:fs';
import path from 'node:path';
import type { Project } from '../core/project.js';
import type { AssetRecord } from '../core/schema.js';
import { ATELIER_ROOT } from '../core/env.js';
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
  // Same content list, but the sheets are loaded from next to this file
  const local = items.map(item =>
    item.type === 'image' ? { ...item, args: [`./${String(item.args[0]).split('/').pop()}`] } : item
  );
  const cutout = items.some(i => i.name === `${asset.id}-cutout`);
  const scripts = [...PACKAGES, ...(cutout ? ['animation'] : [])].map(p => `<script src="${resolveScript(project, p, outDir)}"></script>`).join('\n    ');
  const p = config.export.processors;
  // pixel art is enlarged with hard edges; painted styles are smoothed
  const smooth = !project.isPixelArt(asset);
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
      h2 { font-size: 15px; margin: 16px 0 4px; }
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
      ${asset.collision || Object.keys(asset.collisions ?? {}).length ? '<label><input id="collision" type="checkbox" checked /> collision</label>' : ''}
    </div>
    <div id="error"></div>
    <canvas id="stage"></canvas>
    ${cutout ? '<h2>Cut-out</h2><div class="meta">parts on bones, played by MultiAnimation through cutout-runtime.js</div><canvas id="cutout"></canvas>' : ''}
    <div><img class="sheet" src="./${asset.id}.png" alt="sheet" /></div>
    ${cutout ? `<script>${fs.readFileSync(path.join(ATELIER_ROOT, 'web', 'cutout-runtime.js'), 'utf8').replace('export class', 'class').replace(/<\/script/g, '<\\/script')}\nwindow.CutoutSprite = CutoutSprite;</script>` : ''}
    <script>
      const CONTENT = ${JSON.stringify(local)};
      const ASSET = ${JSON.stringify({ id: asset.id, canvas: asset.canvas, pivot: asset.pivot, baselineY: asset.baselineY })};
      const result = (window.__atelierPreview = { ok: false, sprites: 0, cutouts: 0, error: null });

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
          // the character again, moved by the game's own Animation package
          const rig = CM.get(${JSON.stringify(`${asset.id}-cutout`)});
          const cutouts = [];
          if (rig) {
            const MultiAnimation = window.BasementUniverseAnimation.MultiAnimation;
            for (const animation of Object.keys(rig.animations)) {
              for (const direction of Object.keys(rig.directions)) {
                const sprite = new CutoutSprite(rig, name => CM.get(name), MultiAnimation);
                sprite.direction = direction;
                sprite.play(animation);
                cutouts.push({ animation, direction, sprite });
              }
            }
            result.cutouts = cutouts.length;
          }
          const cutoutCanvas = document.getElementById('cutout');

          function drawCutouts(dt, s) {
            const cc = cutoutCanvas.getContext('2d');
            const cw = ASSET.canvas.width * s, ch = ASSET.canvas.height * s;
            const anims = Object.keys(rig.animations), dirs = Object.keys(rig.directions);
            cutoutCanvas.width = labelW + dirs.length * (cw + gap);
            cutoutCanvas.height = rowLabel + anims.length * (ch + gap);
            cc.imageSmoothingEnabled = ${smooth};
            cc.fillStyle = getComputedStyle(document.body).color;
            cc.font = '12px system-ui, sans-serif';
            dirs.forEach((d, i) => cc.fillText(d, labelW + i * (cw + gap), 12));
            anims.forEach((a, j) => cc.fillText(a, 4, rowLabel + j * (ch + gap) + 14));
            for (const cell of cutouts) {
              const x = labelW + dirs.indexOf(cell.direction) * (cw + gap);
              const y = rowLabel + anims.indexOf(cell.animation) * (ch + gap);
              if (playing.checked) cell.sprite.update(dt);
              cc.strokeStyle = 'rgba(128,128,128,0.35)';
              cc.strokeRect(x + 0.5, y + 0.5, cw - 1, ch - 1);
              cell.sprite.draw(cc, { x: x + ASSET.pivot.x * s, y: y + ASSET.pivot.y * s }, s);
              if (guides.checked) {
                cc.fillStyle = 'rgba(229,72,77,0.8)';
                cc.fillRect(x, y + (ASSET.baselineY + 1) * s, cw, 1);
              }
            }
          }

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
              // an animation's own shape (Phase 19): its direction's, else its own, on its frames; else the asset's
              const own = collision?.animations?.[cell.animation];
              const frameNow = cell.sprite.currentAnimationState?.currentFrame ?? 0;
              const shape = own && (!own.frames || own.frames.includes(frameNow)) ? (own.directions?.[cell.direction] ?? own.shape) : own ? undefined : collision?.type ? collision : undefined;
              if (shape && showCollision?.checked) {
                const collision = shape;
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
            if (rig) drawCutouts(dt, s);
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

/**
 * A tileset's preview: the exported tile-map item loaded through
 * content-manager → texture-atlas → tile-map and drawn with TileMap (its demo
 * layer: an autotiled island for Wang sets), then every tile with its name.
 */
export function tilesetPreviewHtml(project: Project, asset: AssetRecord, items: ContentItem[], outDir: string): string {
  const config = project.config();
  const local = items.map(item => (item.type === 'image' ? { ...item, args: [`./${asset.id}.png`] } : item));
  const scripts = [...PACKAGES.filter(p => p !== 'sprite'), 'tile-map'].map(p => `<script src="${resolveScript(project, p, outDir)}"></script>`).join('\n    ');
  const p = config.export.processors;
  const smooth = !project.isPixelArt(asset);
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
      .tiles { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 16px; }
      .tiles figure { margin: 0; text-align: center; font-size: 11px; color: var(--muted); }
      .tiles canvas { display: block; margin-bottom: 2px; }
    </style>
    ${scripts}
  </head>
  <body>
    <h1>${asset.id}</h1>
    <div class="meta">${asset.canvas.width}×${asset.canvas.height} tiles · loaded through content-manager → texture-atlas → tile-map</div>
    <div class="controls">
      <label>Scale <input id="scale" type="range" min="1" max="8" value="3" /></label>
      <label><input id="grid" type="checkbox" /> tile borders</label>
    </div>
    <div id="error"></div>
    <canvas id="stage"></canvas>
    <div class="tiles" id="tiles"></div>
    <script>
      const CONTENT = ${JSON.stringify(local)};
      const result = (window.__atelierPreview = { ok: false, tiles: 0, error: null });
      (async () => {
        try {
          const CM = window.BasementUniverseContentManager;
          const TA = window.BasementUniverseTextureAtlas;
          const TM = window.BasementUniverseTileMap;
          if (!CM || !TA || !TM) throw new Error('Could not load the @basementuniverse packages (check the script paths in this file)');
          CM.initialise({
            processors: {
              ${JSON.stringify(p.textureAtlas)}: TA.textureAtlasContentProcessor,
              ${JSON.stringify(p.tileMap)}: TM.tileMapOptionsContentProcessor,
            },
          });
          await CM.load(CONTENT);
          const options = CM.get(${JSON.stringify(`${asset.id}-tilemap`)});
          if (!options) throw new Error('Tile map options missing after load');
          const layer = options.layers[0];
          const size = options.tileSize;
          const cols = Math.max(...layer.data.map(r => r.length));
          const rows = layer.data.length;
          const canvas = document.getElementById('stage');
          const ctx = canvas.getContext('2d');
          const scale = document.getElementById('scale');
          const grid = document.getElementById('grid');
          let map;
          function draw() {
            map = new TM.TileMap({ ...options, debug: grid.checked ? { showTileBorders: true } : false });
            const s = Number(scale.value);
            canvas.width = cols * size * s;
            canvas.height = rows * size * s;
            ctx.imageSmoothingEnabled = ${smooth};
            map.draw(ctx, { x: canvas.width, y: canvas.height }, { x: (cols * size) / 2, y: (rows * size) / 2 }, s);
          }
          scale.oninput = grid.onchange = draw;
          draw();
          const list = document.getElementById('tiles');
          for (const tile of layer.tiles) {
            const fig = document.createElement('figure');
            const c = document.createElement('canvas');
            c.width = tile.image.width * 3;
            c.height = tile.image.height * 3;
            const cx = c.getContext('2d');
            cx.imageSmoothingEnabled = ${smooth};
            cx.drawImage(tile.image, 0, 0, c.width, c.height);
            fig.append(c, tile.name);
            list.append(fig);
          }
          result.tiles = layer.tiles.length;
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

export type PreviewBundle = {
  assetId: string;
  /** the UMD builds, as code (found locally) or a URL (unpkg) */
  scripts: { name: string; code?: string; url?: string; from: string }[];
  /** the exported content list, its images as data URLs */
  content: ContentItem[];
  processors: { textureAtlas: string; sprite: string };
  canvas: { width: number; height: number };
  pivot: { x: number; y: number };
  baselineY: number;
  pixel: boolean;
  collision: boolean;
  notes: string[];
  exportedAt?: string;
};

/**
 * Everything a page needs to play an exported sprite through the real packages
 * without loading anything itself (SPEC §12, Phase 10): the MCP Apps export
 * widget and the web app's Export page. The packages are found as the HTML
 * preview finds them, and read rather than linked to.
 */
export function previewBundle(project: Project, asset: AssetRecord): PreviewBundle {
  if (asset.kind === 'tileset') throw new Error(`"${asset.id}" is a tileset: open its HTML preview (exports/${asset.id}/${asset.id}.preview.html), which draws it with tile-map.`);
  const outDir = path.join(project.exportDir(), asset.id);
  const contentFile = path.join(outDir, `${asset.id}.content.json`);
  if (!fs.existsSync(contentFile)) throw new Error(`"${asset.id}" hasn't been exported yet: run export_asset first.`);
  const items = JSON.parse(fs.readFileSync(contentFile, 'utf8')) as ContentItem[];
  const content = items.map(item => {
    if (item.type !== 'image') return item;
    const file = path.join(outDir, String(item.args[0]).split('/').pop() ?? '');
    if (!fs.existsSync(file)) throw new Error(`The exported image ${project.rel(file)} is missing: run export_asset again.`);
    return { ...item, args: [`data:image/png;base64,${fs.readFileSync(file).toString('base64')}`] };
  });
  const scripts = PACKAGES.map(pkg => {
    const src = resolveScript(project, pkg, outDir);
    if (/^https?:/.test(src)) return { name: pkg, url: src, from: 'unpkg' };
    const file = path.resolve(outDir, src);
    return { name: pkg, code: fs.readFileSync(file, 'utf8'), from: project.rel(file).startsWith('..') ? file : project.rel(file) };
  });
  const notes = scripts.filter(s => s.url).map(s => `${s.name} comes from unpkg (latest): install it in the game, or set ATELIER_GAME_COMPONENTS, to play exactly what the game runs.`);
  if (items.some(i => i.name === `${asset.id}-cutout`)) notes.push(`The cut-out plays in the HTML preview (exports/${asset.id}/${asset.id}.preview.html).`);
  const state = project.exportState(asset.id);
  return {
    assetId: asset.id,
    scripts,
    content,
    processors: { textureAtlas: project.config().export.processors.textureAtlas, sprite: project.config().export.processors.sprite },
    canvas: asset.canvas,
    pivot: asset.pivot,
    baselineY: asset.baselineY,
    pixel: project.isPixelArt(asset),
    collision: items.some(i => i.name === `${asset.id}-collision`),
    notes: state.exported && state.stale ? [`Changed since this export (${state.changesSince.join('; ')}): export_asset again to see it.`, ...notes] : notes,
    exportedAt: state.exported ? state.exportedAt : undefined,
  };
}
