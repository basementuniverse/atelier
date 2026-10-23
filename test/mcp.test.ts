import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/mcp/server.js';
import { tempDir } from './helpers.js';

async function connect(root: string) {
  const server = createServer(root);
  const client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const textOf = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');

describe('MCP server', () => {
  it('lists the Phase 0 tools', async () => {
    const client = await connect(tempDir());
    const { tools } = await client.listTools();
    expect(tools.map(t => t.name).sort()).toEqual(
      [
        'animate_from_prompt',
        'asset_collect',
        'asset_create',
        'asset_get',
        'asset_history',
        'asset_list',
        'asset_update',
        'contact_sheet',
        'export_asset',
        'generate_character',
        'import_frames',
        'normalise_frames',
        'project_init',
        'project_status',
        'style_guide_get',
        'style_guide_update',
        'usage_balance',
      ].sort()
    );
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
