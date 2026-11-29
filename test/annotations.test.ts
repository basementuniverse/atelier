import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { annotated, annotationsOf, TOOL_TRAITS } from '../src/mcp/annotations.js';
import { createServer, type ServerOptions } from '../src/mcp/server.js';
import { Project } from '../src/core/project.js';
import { createTask } from '../src/core/tasks.js';
import { createPickRequest, createPoseRequest } from '../src/core/human.js';
import { editModel } from '../src/core/models.js';
import { estimateRest } from '../src/core/rig.js';
import { generateImage } from '../src/core/generate.js';
import { MOTION_TEMPLATES, humanoid } from '../src/core/skeleton.js';
import { libraryDir, motionFrom2D, saveMotion } from '../src/core/motions.js';
import { exportAsset } from '../src/export/export.js';
import { normaliseAsset } from '../src/core/ops.js';
import { Providers } from '../src/providers/registry.js';
import { fakeLudo } from './fakes.js';
import { figurePng, tempDir, walkFrames } from './helpers.js';

async function connect(root: string, opts: ServerOptions = {}) {
  const server = createServer(root, opts);
  const client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const textOf = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');

/** Every file's hash (the database by its rows, as its files change with every open), so a write anywhere shows */
function snapshot(...dirs: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const hash = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, e.name);
      if (e.isDirectory()) walk(file);
      else if (e.name === 'atelier.db') {
        const db = new DatabaseSync(file, { readOnly: true });
        for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]) {
          out[`${file}#${name}`] = hash(JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()));
        }
        db.close();
      } else if (!/\.db-(wal|shm)$/.test(e.name)) out[file] = hash(fs.readFileSync(file));
    }
  };
  dirs.forEach(walk);
  return out;
}

/** A project with something for every read-only tool to read */
async function populated() {
  const root = tempDir();
  const project = new Project(root);
  project.init({ name: 'annotated', render: 'painted' });
  project.updateConfig({ web: { enabled: false } });
  project.createAsset({ id: 'hero', description: 'hero', canvas: { width: 32, height: 32 }, directions: '4' });
  for (const d of ['s', 'w', 'n']) {
    project.writeFrames('hero', 'raw', 'stand', d, [await figurePng({ size: 32 })]);
    project.writeFrames('hero', 'raw', 'walk', d, await walkFrames(4, 32));
  }
  project.updateAsset('hero', { animations: { stand: { frames: 1 }, walk: { frames: 4, fps: 8, mode: 'repeat' } } });
  await normaliseAsset(project, { assetId: 'hero' });
  await exportAsset(project, 'hero');
  await editModel(project, 'hero', { primitives: { shapes: [{ type: 'box', position: [0, 0.5, 0], size: [1, 1, 1] }] } } as never);
  const ludo = fakeLudo({ imageSize: 32 });
  const providers = Providers.of({ ludo: ludo.client });
  const { done } = await generateImage(project, providers, { assetId: 'hero', n: 2, candidates: true, timeoutSec: 5 });
  await estimateRest(project, providers, { assetId: 'hero', method: 'fit' });
  const pose = await createPoseRequest(project, { assetId: 'hero', directions: ['s'] });
  const pick = createPickRequest(project, { assetId: 'hero' });
  const task = createTask(project, { kind: 'edit', title: 'Fix the ears', assetId: 'hero', status: 'queued' }, 'you');
  saveMotion(project, motionFrom2D(humanoid('h'), 'walk', MOTION_TEMPLATES['walk-8']()), 'project');
  return { root, project, providers, genId: done[0], pose, pick, task };
}

describe('tool annotations', () => {
  it('are on every tool, and list no tool that is gone', async () => {
    const client = await connect(tempDir());
    const { tools } = await client.listTools();
    expect(tools.map(t => t.name).sort()).toEqual(Object.keys(TOOL_TRAITS).sort());
    for (const t of tools) {
      expect(t.title, t.name).toBeTruthy();
      expect(t.annotations, t.name).toMatchObject(annotationsOf(t.name));
      for (const hint of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const) expect(typeof t.annotations![hint], `${t.name} ${hint}`).toBe('boolean');
      const cost = TOOL_TRAITS[t.name].cost;
      expect(t._meta, t.name).toMatchObject({ 'atelier/cost': cost });
      // a paid call is never read-only or closed, and says so first
      if (cost !== 'free') {
        expect(t.annotations, t.name).toMatchObject({ readOnlyHint: false, openWorldHint: true, idempotentHint: false });
        expect(t.description, t.name).toMatch(cost === 'paid' ? /^Paid/ : /^(Sometimes paid|Paid|Free)/);
      } else expect(t.description, t.name).not.toMatch(/^Paid/);
    }
    expect(() => annotated('no_such_tool', {})).toThrow(/annotations\.ts/);
  });

  it('call destructive any tool that takes something away or writes to a named file', async () => {
    const client = await connect(tempDir());
    const { tools } = await client.listTools();
    for (const t of tools) {
      if (t.annotations!.readOnlyHint || t.annotations!.destructiveHint) continue;
      const taken = Object.keys(t.inputSchema.properties ?? {}).filter(p => ['remove', 'removeTags', 'overwrite', 'replace', 'rename', 'pick', 'file', 'patch', 'delete'].includes(p));
      expect(taken, t.name).toEqual([]);
    }
  });

  it('keep the widget on the tools that have one', async () => {
    const client = await connect(tempDir());
    const { tools } = await client.listTools();
    expect((tools.find(t => t.name === 'contact_sheet')!._meta as any).ui.resourceUri).toMatch(/^ui:\/\/atelier\/widget-/);
    expect((tools.find(t => t.name === 'ui_frames')!._meta as any).ui.visibility).toEqual(['app']);
  });

  it('call free only the tools that hand no provider a job', () => {
    for (const f of fs.readdirSync('src/mcp').filter(n => n.endsWith('.ts'))) {
      for (const part of fs.readFileSync(`src/mcp/${f}`, 'utf8').split(/(?:server\.registerTool|registerAppTool)\(/).slice(1)) {
        const name = /'([a-z_0-9]+)'/.exec(part)![1];
        const t = TOOL_TRAITS[name];
        // what a handler passes the providers to is what may spend
        const body = part.split(/\n {2}(?:\/\*\*|const|\/\/)/)[0];
        if (/\(\s*project, providers\b/.test(body)) expect(t.cost !== 'free' || t.network, name).toBe(true);
      }
    }
  });

  it('say read-only only of tools that write nothing', async () => {
    const { root, project, providers, genId, pose, pick, task } = await populated();
    const args: Record<string, Record<string, unknown>> = {
      asset_get: { id: 'hero' }, asset_history: { id: 'hero' }, motion_get: { id: 'walk' }, contact_sheet: { assetId: 'hero' }, render_model: { assetId: 'hero', direction: 's', size: 32 },
      task_get: { id: task.id }, ui_frames: { assetId: 'hero' }, ui_candidates: { assetId: 'hero', genId }, ui_state: { requestId: pick.id, assetId: 'hero', taskIds: [task.id] }, ui_request: { id: pose.id },
      ui_pose_preview: { id: pose.id, direction: 's', joints: (pose.payload as any).poses.s.joints, motion: 'walk' }, ui_objects: { args: { assetId: 'hero', sources: ['raw:stand/s'] } }, ui_export_preview: { assetId: 'hero' },
    };
    const client = await connect(root, { providers });
    await client.callTool({ name: 'usage_report', arguments: {} }); // the session's own row in the database, made once
    project.close();
    const before = snapshot(root, libraryDir());
    const failed: string[] = [];
    for (const [name, t] of Object.entries(TOOL_TRAITS)) {
      if (t.effect !== 'reads') continue;
      const r = await client.callTool({ name, arguments: args[name] ?? {} });
      if (r.isError) failed.push(`${name}: ${textOf(r)}`);
      expect(snapshot(root, libraryDir()), name).toEqual(before);
    }
    expect(failed).toEqual([]);
    await client.close();
  }, 60_000);
});
