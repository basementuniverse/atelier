import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { OpenAIClient, openaiUsage } from '../src/providers/openai.js';
import { editImage, generateImage } from '../src/core/generate.js';
import { BudgetError } from '../src/core/costs.js';
import { blank, decode, encode } from '../src/image/raw.js';
import { tempDir } from './helpers.js';
import { fakeOpenAI } from './fakes.js';

function setup() {
  const project = new Project(tempDir());
  project.init({ name: 'test', render: 'painted' });
  project.createAsset({ id: 'chest', kind: 'prop', description: 'a wooden treasure chest', canvas: { width: 48, height: 32 }, directions: '1' });
  const openai = fakeOpenAI();
  return { project, ...openai, providers: Providers.of({ openai: openai.client }) };
}

describe('OpenAI provider', () => {
  it('prices token usage', () => {
    const u = openaiUsage('gpt-image-2.5-flare', { usage: { input_tokens: 1000, input_tokens_details: { text_tokens: 1000 }, output_tokens: 10000 } });
    expect(u?.usd).toBeCloseTo((1000 * 5 + 10000 * 30) / 1e6);
    expect(openaiUsage('some-unknown-model', { usage: { output_tokens: 5 } })).toBeUndefined();
  });

  it('builds generation bodies from the style guide', () => {
    expect(
      OpenAIClient.generateBody({ prompt: 'chest', size: { width: 96, height: 64 }, n: 2 }, { model: 'gpt-image-2.5-flare', editModel: 'x', quality: 'low', background: 'transparent' })
    ).toEqual({ model: 'gpt-image-2.5-flare', prompt: expect.stringMatching(/^chest\. The subject alone, cut out on a fully transparent background/), n: 2, size: '1536x1024', quality: 'low', background: 'transparent', output_format: 'png' });
  });

  it('asks for a cut-out in words, because the parameter alone leaves a painted backdrop (seen live)', () => {
    const style = { model: 'm', editModel: 'x', quality: 'low', background: 'transparent' } as const;
    const req = { prompt: 'a lantern', size: { width: 64, height: 64 } };
    expect(OpenAIClient.generateBody(req, style).prompt).toMatch(/no backdrop/);
    // a scene or a tile wants its background
    expect(OpenAIClient.generateBody({ ...req, transparent: false }, style)).toMatchObject({ prompt: 'a lantern', background: 'opaque' });
    expect(OpenAIClient.generateBody(req, { ...style, background: 'auto' }).prompt).toBe('a lantern');
  });

  it('generates a prop (routed as the only configured provider) and records USD', async () => {
    const { project, providers, calls } = setup();
    project.updateStyleGuide({ promptPrefix: 'storybook watercolour', providerStyle: { openai: { quality: 'high' } } });
    const r = await generateImage(project, providers, { assetId: 'chest', timeoutSec: 5 });
    expect(r.warnings).toEqual([]);
    expect(calls[0].url).toBe('https://api.openai.com/v1/images/generations');
    expect(calls[0].headers?.Authorization).toBe('Bearer test-openai');
    expect(calls[0].body).toMatchObject({ model: 'gpt-image-2.5-flare', quality: 'high', background: 'transparent', size: '1536x1024' });
    expect(calls[0].body.prompt).toMatch(/^a wooden treasure chest\. Style: storybook watercolour\. The subject alone/);
    const img = await decode(project.listFrameFiles('chest', 'raw', 'stand', 'default')[0]);
    expect([img.width, img.height]).toEqual([48, 32]);
    const [entry] = project.db().ledger();
    expect(entry).toMatchObject({ provider: 'openai', unit: 'usd', estimated: false });
    expect(entry.usd).toBeCloseTo((100 * 5 + 4000 * 30) / 1e6);
  });

  it('sends edits as multipart with the mask inverted to OpenAI alpha', async () => {
    const { project, providers, calls } = setup();
    await generateImage(project, providers, { assetId: 'chest', timeoutSec: 5 });
    // white rectangle = area to change
    const mask = blank(48, 32);
    for (let y = 0; y < 32; y++) for (let x = 0; x < 48; x++) {
      const i = (y * 48 + x) * 4;
      const v = x < 24 ? 255 : 0;
      mask.data[i] = mask.data[i + 1] = mask.data[i + 2] = v;
      mask.data[i + 3] = 255;
    }
    fs.writeFileSync(path.join(project.root, 'mask.png'), await encode(mask));
    await editImage(project, providers, { assetId: 'chest', animation: 'stand', direction: 'default', prompt: 'add gold trim', mask: 'mask.png', timeoutSec: 5 });
    const form = calls[1].form!;
    expect(calls[1].url).toMatch(/\/images\/edits$/);
    expect(form.get('model')).toBe('gpt-image-2.5-sunburst');
    expect(form.get('prompt')).toBe('add gold trim');
    const sent = await decode(Buffer.from(await (form.get('mask') as Blob).arrayBuffer()));
    expect(sent.data[3]).toBe(0); // left half (white in our mask) is editable → alpha 0
    expect(sent.data[(47) * 4 + 3]).toBe(255);
    expect(project.provenance('chest').map(e => e.op)).toEqual(['generate_image', 'edit_image']);
  });

  it('refuses a call whose estimate would exceed the USD budget', async () => {
    const { project, providers, calls } = setup();
    project.updateConfig({ budgets: { perSessionUsd: 0.05 } });
    project.updateStyleGuide({ providerStyle: { openai: { quality: 'high' } } });
    await expect(generateImage(project, providers, { assetId: 'chest', timeoutSec: 5 })).rejects.toThrow(BudgetError);
    expect(calls).toHaveLength(0);
  });
});
