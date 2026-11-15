import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Project } from '../src/core/project.js';
import { createReference, extractReference, generateReference, keyBackground, referencePlan, splitSheet } from '../src/core/refsheets.js';
import { frontReference, readReferences, resolveRef } from '../src/core/references.js';
import { generateImage } from '../src/core/generate.js';
import { extractObjects } from '../src/core/layers.js';
import { createTask, setMarkup } from '../src/core/tasks.js';
import { taskImages } from '../src/core/taskview.js';
import { listGenerations, revertAsset } from '../src/core/revert.js';
import { exportAsset, exportProject } from '../src/export/export.js';
import { Providers } from '../src/providers/registry.js';
import { OpenAIClient } from '../src/providers/openai.js';
import { blank, decode, encode, imageSize, type Rgba } from '../src/image/raw.js';
import { BudgetError } from '../src/core/costs.js';
import { figure, figurePng, fillRect, tempDir } from './helpers.js';

const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

/** Three figures side by side on a flat white background, like a sheet drawn by a model */
function sheet(width = 300, height = 120, opaque = true): Rgba {
  const img = blank(width, height);
  if (opaque) fillRect(img, 0, 0, width, height, [250, 250, 250]);
  fillRect(img, 20, 20, 50, 80, [200, 40, 40]);
  fillRect(img, 120, 30, 50, 70, [40, 200, 40]);
  fillRect(img, 220, 10, 50, 90, [40, 40, 200]);
  return img;
}

/**
 * A fake OpenAI whose edits draw a figure (a single image) or, when the
 * prompt asks for a reference sheet, three figures on transparency.
 */
function fakeOpenAI() {
  const calls: { url: string; prompt: string; images: number }[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const form = init?.body as FormData;
    const prompt = String(form.get?.('prompt') ?? JSON.parse(String(init?.body ?? '{}')).prompt ?? '');
    calls.push({ url: String(input), prompt, images: form.getAll?.('image[]').length ?? 0 });
    const png = /reference sheet/.test(prompt) ? await encode(sheet(1536, 1024, false)) : await figurePng({ size: 256, canvas: 1024 });
    return json(200, { created: 1, data: [{ b64_json: png.toString('base64') }], usage: { input_tokens: 100, input_tokens_details: { text_tokens: 100, image_tokens: 0 }, output_tokens: 4000, total_tokens: 4100 } });
  }) as typeof fetch;
  return { providers: Providers.of({ openai: new OpenAIClient({ apiKey: 'test', fetch: fetchImpl }) }), calls };
}

async function setup() {
  const project = new Project(tempDir());
  project.init({ name: 'refs', render: 'painted' });
  // a mockup: a red crate and a green tree on a grey floor, as a scene
  const mockup = blank(200, 100);
  fillRect(mockup, 0, 0, 200, 100, [120, 120, 120]);
  fillRect(mockup, 20, 40, 30, 30, [200, 40, 40]);
  fillRect(mockup, 120, 20, 40, 60, [40, 160, 40]);
  fs.writeFileSync(path.join(project.root, 'mockup.png'), await encode(mockup));
  project.createAsset({ id: 'tavern', kind: 'scene', description: 'a tavern mockup', canvas: { width: 100, height: 50 }, directions: ['default'], mirror: 'generate' });
  project.writeFrames('tavern', 'raw', 'stand', 'default', [await encode(mockup)]);
  project.updateAsset('tavern', { animations: { stand: { frames: 1, fps: 1, mode: 'repeat' } }, defaultAnimation: 'stand' });
  fs.writeFileSync(path.join(project.root, 'sheet.png'), await encode(sheet()));
  return project;
}

describe('splitting sheets', () => {
  it('keys out a flat background and finds the figures in reading order', async () => {
    const keyed = keyBackground(sheet())!;
    expect(keyed.data[3]).toBe(0);
    expect(keyed.data[(30 * 300 + 30) * 4 + 3]).toBe(255);
    const parts = splitSheet(sheet());
    expect(parts.map(p => [p.width, p.height])).toEqual([
      [50, 80],
      [50, 70],
      [50, 90],
    ]);
    // a busy picture with no flat edge isn't a sheet
    const busy = figure({ size: 64 });
    fillRect(busy, 0, 0, 32, 64, [10, 10, 10]);
    fillRect(busy, 32, 0, 32, 64, [250, 250, 250]);
    expect(keyBackground(busy)).toBeUndefined();
  });
});

describe('reference_create and ref: specs', () => {
  it('makes a reference from a sheet, split and labelled, that other assets can point at', async () => {
    const project = await setup();
    const r = await createReference(project, { id: 'knight', description: 'a knight in blue armour', images: ['sheet.png'], split: true, labels: ['front', 'side', 'back'] });
    expect(r.created).toBe(true);
    expect(r.asset).toMatchObject({ kind: 'reference', directions: ['default'], reference: { labels: ['front', 'side', 'back'], made: 'import' } });
    const files = project.listFrameFiles('knight', 'raw', 'stand', 'default');
    expect(files).toHaveLength(3);
    // one canvas for all, as big as the largest (trimmed, with a margin), in working pixels
    const sizes = await Promise.all(files.map(f => imageSize(f)));
    expect(new Set(sizes.map(s => `${s.width}×${s.height}`)).size).toBe(1);
    expect(sizes[0]).toEqual({ width: 50, height: 90 });
    expect(r.asset.canvas).toEqual({ width: 50, height: 90 });

    expect(resolveRef(project, 'ref:knight').map(i => i.label)).toEqual(['front', 'side', 'back']);
    expect(resolveRef(project, 'ref:knight/2')[0].label).toBe('side');
    expect(resolveRef(project, 'ref:knight/back')[0].index).toBe(3);
    expect(() => resolveRef(project, 'ref:knight/top')).toThrow(/has no image top: it has 1 \(front\), 2 \(side\), 3 \(back\)/);
    expect(() => resolveRef(project, 'ref:nobody')).toThrow(/No asset "nobody"/);

    // a character pointed at it: generations use it when the call passes no references
    project.createAsset({ id: 'hero', description: 'a knight', canvas: { width: 128, height: 128 }, directions: '4' });
    project.updateAsset('hero', { references: ['ref:knight'] });
    expect(readReferences(project, project.asset('hero'))).toHaveLength(3);
    expect(readReferences(project, project.asset('hero'), [])).toHaveLength(0);
    // a provider that takes one picks the front view
    expect(frontReference(project, project.asset('hero'))).toMatchObject({ name: 'ref:knight/front', of: 3 });
    const { providers, calls } = fakeOpenAI();
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    expect(calls.at(-1)!.url).toMatch(/images\/edits$/);
    expect(calls.at(-1)!.images).toBe(3);

    // references are art direction, not game content
    await expect(exportAsset(project, 'knight')).rejects.toThrow(/is a reference/);
    const all = await exportProject(project);
    expect(all.skipped.find(s => s.assetId === 'knight')?.reason).toMatch(/reference/);

    // adding to it, and refusing to overwrite it by accident
    await expect(createReference(project, { id: 'knight', description: 'x', images: ['mockup.png'] })).rejects.toThrow(/append: true/);
    await createReference(project, { id: 'knight', description: 'x', images: ['mockup.png'], append: true });
    expect(project.asset('knight').reference?.labels).toEqual(['front', 'side', 'back', 'mockup']);
  });
});

describe('reference_extract', () => {
  it('cuts boxes out of a mockup, limited by a mask, for free', async () => {
    const project = await setup();
    const mask = blank(200, 100);
    fillRect(mask, 0, 0, 200, 100, [0, 0, 0]);
    fillRect(mask, 120, 20, 40, 60, [255, 255, 255]); // only the tree
    fs.writeFileSync(path.join(project.root, 'mask.png'), await encode(mask));

    const r = await extractReference(project, Providers.of({}), {
      assetId: 'tavern',
      id: 'props',
      description: 'props from the tavern',
      regions: [
        { x: 15, y: 35, width: 40, height: 40, label: 'crate' },
        { x: 110, y: 10, width: 60, height: 80, label: 'tree' },
      ],
    });
    expect(r.pieces.map(p => p.label)).toEqual(['crate', 'tree']);
    expect(project.asset('props').reference).toMatchObject({ labels: ['crate', 'tree'], made: 'extract', from: { sources: ['ref:tavern'] } });
    expect(project.provenance('tavern').at(-1)).toMatchObject({ op: 'reference_extract', affectsExport: false });

    // with the mask, the floor around the tree is gone
    await extractReference(project, Providers.of({}), { assetId: 'tavern', id: 'tree', mask: 'mask.png' });
    const tree = await decode(project.listFrameFiles('tree', 'raw', 'stand', 'default')[0]);
    const grey = [...Array(tree.width * tree.height).keys()].filter(p => tree.data[p * 4 + 3] && tree.data[p * 4] === 120).length;
    expect(grey).toBe(0);

    await expect(extractReference(project, Providers.of({}), { assetId: 'tavern', id: 'x', regions: [{ x: 500, y: 0, width: 10, height: 10 }] })).rejects.toThrow(/outside/);
  });

  it("takes the boxes and the mask from a task's markup", async () => {
    const project = await setup();
    const task = createTask(
      project,
      {
        kind: 'reference',
        title: 'Trees like this one',
        assetId: 'tavern',
        scope: { stage: 'raw' },
        instructions: 'make four variations of the tree',
        annotations: [
          { id: 1, type: 'box', at: 'stand/default/1', rect: { x: 110, y: 10, width: 60, height: 80 }, note: 'the green tree' },
          { id: 2, type: 'pin', at: 'stand/default/1', x: 30, y: 50, note: 'not this' },
        ],
      },
      'you'
    );
    // what task_get shows Claude: the mockup with the box numbered on it
    const shown = await taskImages(project, task);
    expect(shown.images.map(i => i.label).join('\n')).toMatch(/1/);
    expect(shown.missing).toEqual([]);

    const r = await extractReference(project, Providers.of({}), { assetId: 'tavern', id: 'tree', taskId: task.id });
    expect(r.pieces).toHaveLength(1);
    expect(r.pieces[0]).toMatchObject({ label: 'the-green-tree', box: { x: 110, y: 10, width: 60, height: 80 } });
    expect(project.asset('tree').reference?.from?.task).toBe(task.id);

    // a mask painted on the task, with no boxes
    const t2 = createTask(project, { kind: 'reference', title: 'The crate', assetId: 'tavern', scope: { stage: 'raw' } }, 'you');
    const mask = blank(200, 100);
    fillRect(mask, 20, 40, 30, 30, [255, 255, 255]);
    await setMarkup(project, t2.id, { mask: `data:image/png;base64,${(await encode(mask)).toString('base64')}`, maskAt: 'stand/default/1' });
    const r2 = await extractReference(project, Providers.of({}), { assetId: 'tavern', id: 'crate', taskId: t2.id });
    expect(r2.pieces[0].box).toEqual({ x: 20, y: 40, width: 30, height: 30 });
  });

  it('redraws each cut-out on its own, paid and revertible', async () => {
    const project = await setup();
    const { providers, calls } = fakeOpenAI();
    const r = await extractReference(project, providers, {
      assetId: 'tavern',
      id: 'tree',
      description: 'a green tree',
      regions: [{ x: 110, y: 10, width: 60, height: 80, label: 'tree' }],
      cleanup: 'redraw',
      timeoutSec: 5,
    });
    expect(r.result?.done).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].prompt).toMatch(/^tree: exactly the one in the input image, drawn again on its own: whole and uncropped/);
    expect(calls[0].images).toBe(1);
    expect(project.db().ledger({}).some(l => l.op === 'reference_extract')).toBe(true);
    expect(project.asset('tree').reference?.labels).toEqual(['tree']);
    const gens = listGenerations(project, 'tree');
    expect(gens[0].restores).toEqual(['reference image 1']);
    await revertAsset(project, { assetId: 'tree', genId: gens[0].genId });
    expect(project.listFrameFiles('tree', 'raw', 'stand', 'default')).toHaveLength(1);
  });
});

describe('reference_generate', () => {
  it('plans variations, turnarounds and poses', () => {
    expect(referencePlan('variations', 'a tree', 1, { count: 2 }).map(p => p.label)).toEqual(['variation-1', 'variation-2']);
    expect(referencePlan('variations', 'a tree', 1, { items: ['a tall pine'] })[0]).toMatchObject({ label: 'a-tall-pine', prompt: expect.stringMatching(/a different one .*: a tall pine$/) });
    expect(referencePlan('turnaround', 'a knight', 1, {}).map(p => p.label)).toEqual(['s', 'w', 'n']);
    expect(referencePlan('turnaround', 'a knight', 1, { directions: ['e'] })[0].prompt).toMatch(/side view, facing right/);
    expect(() => referencePlan('poses', 'a knight', 1, {})).toThrow(/needs items/);
  });

  it('draws a turnaround as separate images from a cut-out, then a sprite from it', async () => {
    const project = await setup();
    await extractReference(project, Providers.of({}), { assetId: 'tavern', id: 'knight', description: 'a knight in red', regions: [{ x: 15, y: 35, width: 40, height: 40 }] });
    const { providers, calls } = fakeOpenAI();
    const r = await generateReference(project, providers, { id: 'knight-turn', from: ['knight'], mode: 'turnaround', timeoutSec: 5 });
    expect(r.result.done).toHaveLength(1);
    expect(calls).toHaveLength(3);
    expect(calls.every(c => c.images === 1 && /images\/edits$/.test(c.url))).toBe(true);
    expect(calls[1].prompt).toMatch(/^a knight in red: the same character as in the input image, side view, facing left/);
    const ref = project.asset('knight-turn');
    expect(ref.reference).toMatchObject({ labels: ['s', 'w', 'n'], made: 'generate', mode: 'turnaround', from: { sources: ['ref:knight'] } });
    expect(project.listFrameFiles('knight-turn', 'raw', 'stand', 'default')).toHaveLength(3);
    // trimmed to the figure (256 of the 1024 drawn), not kept at the size it came back
    expect(ref.canvas.width).toBeLessThan(200);

    // the cost is one image each, and the ledger knows it
    const job = project.db().jobs({}).find(j => j.kind === 'reference')!;
    expect(job.op.reference?.labels).toEqual(['s', 'w', 'n']);

    // pointing a character at the front view
    project.createAsset({ id: 'hero', description: 'a knight in red', canvas: { width: 128, height: 128 }, directions: ['s'] });
    await generateImage(project, providers, { assetId: 'hero', references: ['ref:knight-turn/s'], timeoutSec: 5 });
    expect(calls.at(-1)!.images).toBe(1);
    expect(project.listFrameFiles('hero', 'raw', 'stand', 's')).toHaveLength(1);
  });

  it('draws a sheet in one request and cuts it into labelled figures', async () => {
    const project = await setup();
    await createReference(project, { id: 'tree', description: 'a round green tree', images: ['mockup.png'] });
    const { providers, calls } = fakeOpenAI();
    const r = await generateReference(project, providers, { id: 'trees', from: ['ref:tree'], mode: 'variations', items: ['an oak', 'a pine', 'a birch'], layout: 'sheet', timeoutSec: 5 });
    expect(calls).toHaveLength(1);
    expect(calls[0].prompt).toMatch(/a reference sheet on one image with 3 separate drawings .* From left to right: 1\. .*an oak; 2\./);
    expect(r.result.warnings).toEqual([]);
    expect(project.asset('trees').reference?.labels).toEqual(['an-oak', 'a-pine', 'a-birch']);
    expect(project.listFrameFiles('trees', 'raw', 'stand', 'default')).toHaveLength(3);
  });

  it('leaves no empty reference behind when the budget refuses', async () => {
    const project = await setup();
    project.updateConfig({ budgets: { perSessionUsd: 0.0001 } });
    const { providers } = fakeOpenAI();
    await expect(generateReference(project, providers, { id: 'nope', from: ['tavern'], mode: 'variations', timeoutSec: 5 })).rejects.toThrow(BudgetError);
    expect(project.hasAsset('nope')).toBe(false);
  });
});

describe('extract_objects into references', () => {
  it('makes a reference asset per object, kept as drawn', async () => {
    const project = await setup();
    const layer = blank(200, 100);
    fillRect(layer, 20, 40, 30, 30, [200, 40, 40]);
    fillRect(layer, 120, 20, 40, 60, [40, 160, 40]);
    fs.writeFileSync(path.join(project.root, 'layer.png'), await encode(layer));
    const r = await extractObjects(project, { assetId: 'tavern', sources: ['layer.png'], into: 'references', names: ['crate', 'tree'] });
    expect(r.objects.map(o => o.assetId)).toEqual(['crate', 'tree']);
    expect(project.asset('tree')).toMatchObject({ kind: 'reference', reference: { made: 'extract', from: { sources: ['ref:tavern'] } } });
    expect(resolveRef(project, 'ref:tree')).toHaveLength(1);
  });
});

describe('the web app', () => {
  it('uploads a reference, cuts out what the marks show, and points assets at references', async () => {
    const { startWebServer } = await import('../src/web/server.js');
    const project = await setup();
    const web = await startWebServer(project, Providers.of({}), { port: 0 });
    try {
      const call = async (p: string, method = 'GET', body?: unknown) => {
        const res = await fetch(`${web.url}/api/${p}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json() };
      };
      const dataUrl = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`;

      // a sheet uploaded and split
      const up = await call('references', 'POST', { id: 'knight', description: 'a knight', images: [{ name: 'sheet.png', data: dataUrl(await encode(sheet())) }], split: true });
      expect(up.status).toBe(200);
      expect(project.asset('knight').reference?.labels).toEqual(['1', '2', '3']);
      const view = await call('assets/knight');
      expect(view.body.images.map((i: { label: string }) => i.label)).toEqual(['1', '2', '3']);
      expect(view.body.usedBy).toEqual([]);

      // labels: one per image, unique
      expect((await call('assets/knight', 'PATCH', { reference: { labels: ['front', 'side'] } })).status).toBe(400);
      expect((await call('assets/knight', 'PATCH', { reference: { labels: ['front', 'side', 'back'] } })).status).toBe(200);
      expect(project.provenance('knight').at(-1)).toMatchObject({ op: 'web_edit', affectsExport: false });

      // a box on the mockup, free
      const cut = await call('assets/tavern/extract', 'POST', { id: 'crate', at: 'stand/default/1', regions: [{ x: 15, y: 35, width: 40, height: 40, label: 'Red crate' }] });
      expect(cut.status).toBe(200);
      expect(project.asset('crate').reference?.labels).toEqual(['red-crate']);
      expect((await call('assets/tavern/extract', 'POST', { id: 'crate', at: 'stand/default/1', regions: [{ x: 0, y: 0, width: 4, height: 4 }] })).status).toBe(400);

      // an asset drawn from references, and the brief picking them
      project.createAsset({ id: 'hero', description: 'a knight', canvas: { width: 64, height: 64 }, directions: '4' });
      expect((await call('assets/hero', 'PATCH', { references: ['ref:knight/front', 'ref:crate'] })).status).toBe(200);
      expect((await call('assets/hero', 'PATCH', { references: ['ref:knight/top'] })).status).toBe(400);
      expect((await call('assets/hero', 'PATCH', { references: ['ref:crate'] })).status).toBe(200);
      expect(project.asset('hero').references).toEqual(['ref:crate']);
      expect((await call('assets/hero')).body.references[0].images).toHaveLength(1);
      expect((await call('assets/crate')).body.usedBy).toEqual(['hero']);

      const options = await call('briefs');
      expect(options.body.references.map((r: { id: string }) => r.id).sort()).toEqual(['crate', 'knight', 'tavern']);
      const brief = await call('briefs', 'POST', { asset: { id: 'squire', description: 'a squire', canvas: { width: 64, height: 64 }, references: ['ref:knight/side'] } });
      expect(brief.status).toBe(200);
      expect(project.asset('squire').references).toEqual(['ref:knight/side']);
      expect((await call('briefs', 'POST', { asset: { id: 'page', description: 'a page', canvas: { width: 64, height: 64 }, references: ['ref:nobody'] } })).status).toBe(400);
      expect(project.hasAsset('page')).toBe(false);
    } finally {
      await web.close();
    }
  });
});
