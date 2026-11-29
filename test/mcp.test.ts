import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { createServer, type ServerOptions } from '../src/mcp/server.js';
import { Providers } from '../src/providers/registry.js';
import { tempDir } from './helpers.js';
import { Project } from '../src/core/project.js';
import { startWebServer } from '../src/web/server.js';
import { pageUrl } from '../src/web/access.js';
import { fakeLudo, fakeReplicate } from './fakes.js';
import fs from 'node:fs';
import path from 'node:path';
import { blank, encode, resize } from '../src/image/raw.js';
import { figure, fillRect } from './helpers.js';

async function connect(root: string, opts: ServerOptions = {}) {
  const server = createServer(root, opts);
  const client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const textOf = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');

describe('MCP server', () => {
  it('reports a version that changes with the tool schemas, and tells the client to list tools again', async () => {
    const server = createServer(tempDir());
    const client = new Client({ name: 'test', version: '0' });
    let changed = 0;
    client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
      changed++;
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const version = client.getServerVersion()!.version;
    expect(version).toMatch(/^\d+\.\d+\.\d+-tools\.[0-9a-f]{10}$/);
    // the same schemas, the same version
    const again = await connect(tempDir());
    expect(again.getServerVersion()!.version).toBe(version);
    await new Promise(r => setTimeout(r, 20));
    expect(changed).toBe(1);
  });

  it('lists the tools', async () => {
    const client = await connect(tempDir());
    const { tools } = await client.listTools();
    expect(tools.map(t => t.name).sort()).toEqual(
      [
        // Phase 0
        'animate_from_prompt',
        'animate_transfer_motion',
        'asset_collect',
        'asset_create',
        'asset_get',
        'asset_history',
        'asset_list',
        'asset_revert',
        'asset_update',
        'contact_sheet',
        'export_asset',
        'export_cutout',
        'generate_character',
        'import_frames',
        'motion_presets',
        'normal_map',
        'normalise_frames',
        'project_init',
        'project_status',
        'style_guide_derive',
        'style_guide_get',
        'style_guide_update',
        'usage_balance',
        // Phase 1
        'animate_from_keyframes',
        'animate_retime',
        'candidate_select',
        'edit_image',
        'export_project',
        'generate_image',
        'generate_rotation',
        'generate_variations',
        'human_pick',
        'human_pose',
        'human_review',
        'job_cancel',
        'job_status',
        'job_wait',
        'palette_extract',
        'preview_gif',
        'project_config_update',
        'qa_report',
        'qa_walk_cycle',
        'quantise_palette',
        'remove_background',
        'usage_report',
        'web_app',
        // after the first live QA round
        'asset_set_mirror',
        'clean_strays',
        // Phase 2
        'decompose_layers',
        'extract_objects',
        'human_mask',
        'outline',
        'drop_shadow',
        'hit_flash',
        'silhouette',
        'palette_swap',
        'pixelate',
        'collision_shape',
        'generate_tileset',
        'import_tileset',
        // Phase 3
        'skeleton_create',
        'skeleton_estimate',
        'skeleton_animate',
        'skeleton_render_guides',
        'animate_from_skeleton',
        // Phase 5
        'task_list',
        'task_get',
        'task_claim',
        'task_update',
        'task_complete',
        'task_create',
        // Phase 6
        'human_annotate',
        'annotate_frames',
        // reference images
        'reference_create',
        'reference_extract',
        'reference_generate',
        'reference_list',
        // Phase 7
        'generate_model',
        'model_fit_view',
        'model_share',
        'model_texture_edit',
        'render_model',
        'human_model',
        // Phase 8
        'motion_list',
        'motion_get',
        'motion_import',
        'motion_edit',
        'body_estimate',
        // after Phase 10
        'motion_delete',
        // Phase 18
        'motion_blend',
        'motion_export',
        'motion_catalogue',
        'motion_from_video',
        'model_clip_pick',
        'generate_pose',
        // Phase 19
        'model_hold',
        // Phase 21
        'animate_edit',
        'upscale_image',
        // Phase 9
        'rig_model',
        'model_clip',
        'animate_from_model',
        // the Phase 1 leftover: per-frame attachment points
        'attachment_keyframes',
        // Phase 10: app-only, for widgets
        'ui_candidates',
        'ui_export_preview',
        'ui_frames',
        'ui_objects',
        // Phase 20: the painters' widgets
        'ui_request',
        'ui_pose_preview',
        'ui_request_submit',
        'ui_state',
        'ui_tasks_select',
        // Phase 12
        'next_steps',
        // Phase 13
        'kit_create',
        'kit_update',
        'kit_part_add',
        'kit_sweep',
        'pose_still',
        // Phase 14
        'direction_audit',
        'model_score',
        // Phase 15
        'qa_review',
        // Phase 16
        'direction_note',
        'template_list',
        'template_save',
        // Phase 17
        'generate_tiles_pro',
        'tile_from_model',
        'scene_layout',
        'scene_blockout',
      ].sort()
    );
  });

  it('runs variations → human_pick → job_wait end to end', async () => {
    const root = tempDir();
    const { client: ludo } = fakeLudo();
    const client = await connect(root, { providers: Providers.of({ ludo }) });
    await client.callTool({ name: 'project_init', arguments: { name: 'e2e', render: 'painted' } });
    await client.callTool({ name: 'project_config_update', arguments: { patch: { web: { port: 0 } } } });
    await client.callTool({ name: 'asset_create', arguments: { id: 'chest', description: 'chest', canvas: { width: 32, height: 32 }, directions: '1', kind: 'prop' } });
    const vars = await client.callTool({ name: 'generate_variations', arguments: { assetId: 'chest', n: 2, timeoutSec: 5 } });
    expect(vars.isError).toBeFalsy();
    expect((vars.content as any[]).some(c => c.type === 'image')).toBe(true);

    const pick = await client.callTool({ name: 'human_pick', arguments: { assetId: 'chest' } });
    const url = textOf(pick).match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+#\/request\/(hum_\w+)/)!;
    expect(url).toBeTruthy();
    const id = url[1];
    const base = url[0].split('/?')[0];
    const status = await client.callTool({ name: 'job_status', arguments: {} });
    expect(JSON.parse(textOf(status)).humanRequests[0].id).toBe(id);

    // the user picks in the browser
    await fetch(`${base}/api/requests/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ index: 2 }) });
    const waited = await client.callTool({ name: 'job_wait', arguments: { id, timeoutSec: 5 } });
    expect(JSON.parse(textOf(waited))).toMatchObject({ id, status: 'done', result: { index: 2, direction: 'default' } });

    const usage = await client.callTool({ name: 'usage_report', arguments: {} });
    expect(JSON.parse(textOf(usage)).session.units).toEqual({ 'ludo:credits': 2 });
    await client.close();
  });

  it('takes a mockup apart: decompose_layers → extract_objects → human_mask → job_wait', async () => {
    const root = tempDir();
    const { client: replicate } = fakeReplicate();
    const client = await connect(root, { providers: Providers.of({ replicate }) });
    await client.callTool({ name: 'project_init', arguments: { name: 'e2e', render: 'painted' } });
    await client.callTool({ name: 'project_config_update', arguments: { patch: { web: { port: 0 } } } });
    const img = blank(96, 64);
    fillRect(img, 0, 0, 96, 64, [90, 140, 90]);
    fs.writeFileSync(path.join(root, 'mockup.png'), await encode(img));

    const layers = await client.callTool({ name: 'decompose_layers', arguments: { assetId: 'tavern', image: 'mockup.png', timeoutSec: 5 } });
    expect(layers.isError).toBeFalsy();
    expect(textOf(layers)).toMatch(/layers:gen_\w+\/2 .*layers\/gen_\w+\/02\.png/);
    expect((layers.content as any[]).some(c => c.type === 'image')).toBe(true);

    const dry = await client.callTool({ name: 'extract_objects', arguments: { assetId: 'tavern', dryRun: true } });
    expect(textOf(dry)).toMatch(/3 object\(s\) \(dry run/);
    const cut = await client.callTool({ name: 'extract_objects', arguments: { assetId: 'tavern', names: ['crate-small', 'crate-big', 'lamp'] } });
    expect(textOf(cut)).toMatch(/→ asset lamp/);
    const list = JSON.parse(textOf(await client.callTool({ name: 'asset_list', arguments: {} })));
    expect(JSON.stringify(list)).toMatch(/lamp/);

    const ask = await client.callTool({ name: 'human_mask', arguments: { assetId: 'lamp', focus: 'the flame' } });
    const url = textOf(ask).match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+#\/request\/(hum_\w+)/)!;
    const [base, id] = [url[0].split('/?')[0], url[1]];
    const mask = blank(8, 30);
    fillRect(mask, 2, 0, 4, 6, [255, 45, 111]);
    await fetch(`${base}/api/requests/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mask: `data:image/png;base64,${(await encode(mask)).toString('base64')}` }),
    });
    const waited = await client.callTool({ name: 'job_wait', arguments: { id, timeoutSec: 5 } });
    expect(textOf(waited)).toMatch(new RegExp(`Pass mask "art/assets/lamp/masks/${id}\\.png" to edit_image`));
    await client.close();
  });

  it('adds effects, variants, a palette swap and a collision shape through the tools', async () => {
    const root = tempDir();
    const client = await connect(root);
    await client.callTool({ name: 'project_init', arguments: { name: 'fx', render: 'pixel' } });
    await client.callTool({ name: 'asset_create', arguments: { id: 'imp', kind: 'character', description: 'imp', canvas: { width: 16, height: 16 }, directions: '1' } });
    const img = blank(16, 16);
    fillRect(img, 5, 4, 6, 10, [60, 120, 200]);
    fs.writeFileSync(path.join(root, 'imp.png'), await encode(img));
    await client.callTool({ name: 'import_frames', arguments: { assetId: 'imp', animation: 'idle', direction: 'default', files: ['imp.png'] } });
    await client.callTool({ name: 'normalise_frames', arguments: { assetId: 'imp' } });

    const flash = await client.callTool({ name: 'hit_flash', arguments: { assetId: 'imp' } });
    expect(textOf(flash)).toMatch(/Variant "hit": idle-hit/);
    expect((flash.content as any[]).some(c => c.type === 'image')).toBe(true);
    const shadow = await client.callTool({ name: 'drop_shadow', arguments: { assetId: 'imp' } });
    expect(textOf(shadow)).toMatch(/Shadow: \d+×\d+ px/);
    const norm = await client.callTool({ name: 'normalise_frames', arguments: { assetId: 'imp' } });
    expect(textOf(norm)).toMatch(/idle-hit\/default: 1 frame\(s\), variant "hit" of idle/);

    expect((await client.callTool({ name: 'palette_swap', arguments: { assetId: 'imp' } })).isError).toBe(true);
    const swap = await client.callTool({ name: 'palette_swap', arguments: { assetId: 'imp', newId: 'imp-red', map: { '#3c78c8': '#c83c3c' } } });
    expect(textOf(swap)).toMatch(/Created imp-red/);

    const hit = await client.callTool({ name: 'collision_shape', arguments: { assetId: 'imp' } });
    expect(textOf(hit)).toMatch(/"type":"rect"/);
    const asset = JSON.parse(textOf(await client.callTool({ name: 'asset_get', arguments: { id: 'imp' } }))).asset;
    // a character in a 3/4 game gets its feet: the bottom quarter of the 10 px body
    // (normalising centred the 6 px body on pivot x = 8)
    expect(asset.collision).toEqual({ type: 'rect', x: 6, y: asset.baselineY - 2, width: 6, height: 3 });
    await client.close();
  });

  it('returns the review URL straight away and reuses a web app already serving the project', async () => {
    const root = tempDir();
    const project = new Project(root);
    project.init({ name: 'reuse' });
    project.createAsset({ id: 'hero', description: 'x', canvas: { width: 16, height: 16 } });
    // e.g. `atelier web` already running for this game
    const running = await startWebServer(project, Providers.of({}), { port: 0, kind: 'web' });
    try {
      const client = await connect(root);
      expect(textOf(await client.callTool({ name: 'web_app', arguments: {} }))).toBe(pageUrl(running.url, root));
      const started = Date.now();
      // timeoutSec is no longer accepted: the tool must never wait for the user
      const review = await client.callTool({ name: 'human_review', arguments: { assetId: 'hero', timeoutSec: 600 } });
      expect(Date.now() - started).toBeLessThan(2000);
      expect(textOf(review)).toMatch(new RegExp(`URL: ${running.url}/\\?token=[\\w-]+#/request/hum_\\w+`));
      expect(textOf(review)).toMatch(/give the user this URL/);
      await client.close();
    } finally {
      await running.close();
    }
  });

  it('measures reference images and hands them back to look at', async () => {
    const root = tempDir();
    const project = new Project(root);
    project.init({ render: 'painted' });
    const sprite = figure({ size: 32 });
    for (let i = 0; i < 6; i++) fillRect(sprite, 1 + i * 5, 1 + i, 3, 2, [200 - i * 20, 40 + i * 30, 90]);
    const big = await resize(sprite, 96, 96, 'nearest');
    fs.writeFileSync(path.join(root, 'look.png'), await encode(big));
    const client = await connect(root);
    const r = (await client.callTool({ name: 'style_guide_derive', arguments: { files: ['look.png'] } })) as { content: { type: string; text?: string }[] };
    expect(r.content[0].text).toMatch(/3 image px to each art pixel \(about 32×32 of art\)/);
    expect(r.content[0].text).toMatch(/promptPrefix is empty/);
    expect(r.content.filter(c => c.type === 'image')).toHaveLength(1);
    expect(project.styleGuide()).toMatchObject({ render: 'pixel', references: ['refs/look.png'] });
  });

  it('initialises a project and creates an asset', async () => {
    const client = await connect(tempDir());
    const init = await client.callTool({ name: 'project_init', arguments: { name: 'Dungeon', render: 'pixel' } });
    expect(textOf(init)).toMatch(/atelier\.json/);
    const created = await client.callTool({
      name: 'asset_create',
      arguments: { id: 'hero', description: 'blue knight', canvas: { width: 64, height: 64 }, directions: '8' },
    });
    const asset = JSON.parse(textOf(created));
    expect(asset.mirror).toEqual({ ne: 'nw', e: 'w', se: 'sw' });
    expect(asset.pivot).toEqual({ x: 32, y: 60 });

    const style = await client.callTool({ name: 'style_guide_update', arguments: { patch: { promptPrefix: 'SNES era' } } });
    expect(JSON.parse(textOf(style)).promptPrefix).toBe('SNES era');
  });

  it('returns tool errors instead of throwing', async () => {
    const client = await connect(tempDir());
    const r = await client.callTool({ name: 'asset_get', arguments: { id: 'nope' } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/No Atelier project|No asset/);
  });
});
