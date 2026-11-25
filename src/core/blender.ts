import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import type { Project } from './project.js';
import type { AssetRecord, ModelRecord } from './schema.js';
import { ATELIER_ROOT, log } from './env.js';
import { newId } from './project.js';
import { lightVector, loadModel, modelPath, type Frame } from './render.js';
import { decode } from '../image/raw.js';
import type { PassImage } from '../../web/render/raster.js';

/**
 * Blender as a render engine (SPEC §12 Phase 14; atelier.json render.engine
 * "blender"): the Recycling Centre's render_glb.py look, with Cycles light and
 * real shadows, placed exactly as the built-in renderer places a model, so
 * either engine's frames land on the same pixels. One Blender run renders
 * every view of a call.
 */

export const BLENDER_SCRIPT = path.join(ATELIER_ROOT, 'scripts', 'blender-render.py');

/** The blender executable: atelier.json render.blender, $ATELIER_BLENDER, or blender on the PATH, if it runs */
export function blenderPath(project?: Project): string | undefined {
  const candidates = [project?.config().render.blender, process.env.ATELIER_BLENDER, 'blender'].filter((c): c is string => !!c);
  for (const c of candidates) {
    try {
      const r = spawnSync(c, ['--version'], { stdio: 'ignore', timeout: 20000 });
      if (r.status === 0) return c;
    } catch {
      // not this one
    }
  }
  return undefined;
}

export type BlenderView = { name: string; yaw: number; pitch: number };

export type BlenderRender = {
  /** by view name: the model as Blender lit it */
  frames: Map<string, PassImage>;
  /** by view name, with `shadow`: the shadow on the ground alone */
  shadows: Map<string, PassImage>;
};

/**
 * Render a model's views in Blender. `frame` is the same frame the built-in
 * renderer takes (assetFrame at the working scale). Files go under the
 * project's .atelier/ while Blender runs (a snap-packaged Blender can't see
 * /tmp) and are removed after.
 */
export async function renderBlender(
  project: Project,
  asset: Pick<AssetRecord, 'id'>,
  record: Pick<ModelRecord, 'file' | 'front' | 'colour'>,
  views: BlenderView[],
  frame: Frame,
  opts: { shadow?: boolean; samples?: number; blender?: string; timeoutMs?: number; /** shadows in these views as well (flipped directions) */ shadowViews?: BlenderView[] } = {}
): Promise<BlenderRender> {
  const shadowViews = opts.shadow ? [...views, ...(opts.shadowViews ?? []).filter(v => !views.some(w => w.name === v.name))] : [];
  const blender = opts.blender ?? blenderPath(project);
  if (!blender) throw new Error('render.engine is "blender" but Blender isn\'t installed or won\'t run. Install it (docs/SETUP.md), set render.blender in atelier.json to its path, or set render.engine back to "builtin".');
  const glb = modelPath(project, asset, record);
  const model = await loadModel(glb);
  const dir = path.join(project.internalDir, 'blender', newId('br'));
  fs.mkdirSync(dir, { recursive: true });
  try {
    const job = {
      glb,
      out: dir,
      front: record.front.yaw,
      ground: model.scene.offset ?? [0, 0, 0],
      gamma: record.colour?.gamma ?? null,
      width: frame.width,
      height: frame.height,
      scale: frame.scale,
      origin: frame.origin,
      views,
      samples: opts.samples ?? project.config().render.samples,
      light: lightVector(project.styleGuide().light.direction),
      shadow: !!opts.shadow,
      shadow_views: shadowViews,
    };
    const jobFile = path.join(dir, 'job.json');
    fs.writeFileSync(jobFile, JSON.stringify(job));
    const started = Date.now();
    await run(blender, ['-b', '--factory-startup', '-P', BLENDER_SCRIPT, '--', jobFile], opts.timeoutMs ?? Math.max(120000, (views.length + shadowViews.length) * 30000));
    log(`blender: ${views.length} view(s)${opts.shadow ? ' and shadows' : ''} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    const read = async (file: string): Promise<PassImage | undefined> => {
      if (!fs.existsSync(file)) return undefined;
      const { width, height, data } = await decode(fs.readFileSync(file));
      return { width, height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) };
    };
    const frames = new Map<string, PassImage>();
    const shadows = new Map<string, PassImage>();
    for (const v of views) {
      const img = await read(path.join(dir, `${v.name}.png`));
      if (!img) throw new Error(`Blender didn't write view "${v.name}"`);
      frames.set(v.name, img);
    }
    for (const v of shadowViews) {
      const s = await read(path.join(dir, `shadow-${v.name}.png`));
      if (s) shadows.set(v.name, s);
    }
    return { frames, shadows };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Run Blender without blocking the server; its own output goes to the log, never stdout (the MCP transport) */
function run(cmd: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    const keep = (b: Buffer) => {
      tail = (tail + b.toString()).slice(-4000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Blender took longer than ${Math.round(timeoutMs / 1000)}s and was stopped`));
    }, timeoutMs);
    child.on('error', e => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0 && !/Traceback|Error: /.test(tail.split('\n').slice(-30).join('\n'))) resolve();
      else reject(new Error(`Blender failed (exit ${code}): ${tail.split('\n').filter(Boolean).slice(-8).join(' | ')}`));
    });
  });
}
