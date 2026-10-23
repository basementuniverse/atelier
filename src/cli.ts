#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './mcp/server.js';
import { Project } from './core/project.js';
import { envFilePath, keyStatus, loadEnv, log, requireKey } from './core/env.js';
import { assetContactSheet, normaliseAsset } from './core/ops.js';
import { exportAsset } from './export/export.js';
import { PixelLabClient } from './providers/pixellab.js';

const HELP = `atelier — game art MCP server

Usage:
  atelier mcp      [--project <dir>]      Run the MCP server on stdio
  atelier init     [--project <dir>] [--render pixel|painted|prerendered-3d]
  atelier status   [--project <dir>]
  atelier normalise <asset> [--project <dir>]
  atelier sheet     <asset> [--project <dir>] [--out file.png] [--stage raw|frames]
  atelier export    <asset> [--project <dir>]
  atelier balance                          PixelLab credits

The project defaults to $ATELIER_PROJECT, then the current directory.
API keys are read from ${envFilePath()}`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      project: { type: 'string', short: 'p' },
      render: { type: 'string' },
      out: { type: 'string', short: 'o' },
      stage: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  loadEnv();
  const [command, arg] = positionals;
  const root = path.resolve(values.project ?? process.env.ATELIER_PROJECT ?? process.cwd());
  const project = new Project(root);

  switch (command) {
    case 'mcp': {
      const server = createServer(root);
      await server.connect(new StdioServerTransport());
      log(`MCP server running for ${root}`);
      return;
    }
    case 'init': {
      const { created } = project.init({ render: values.render as 'pixel' | undefined });
      console.log(created.length ? `Created:\n${created.join('\n')}` : 'Already initialised');
      return;
    }
    case 'status': {
      console.log(JSON.stringify({ root, initialised: project.isInitialised(), keys: keyStatus(), envFile: envFilePath(), assets: project.isInitialised() ? project.listAssets().map(a => a.id) : [] }, null, 2));
      return;
    }
    case 'normalise': {
      if (!arg) throw new Error('Usage: atelier normalise <asset>');
      for (const r of await normaliseAsset(project, { assetId: arg })) {
        console.log(`${r.animation}/${r.direction}: ${r.frames} frame(s)${r.mirroredFrom ? ` (mirror of ${r.mirroredFrom})` : ''}`);
      }
      return;
    }
    case 'sheet': {
      if (!arg) throw new Error('Usage: atelier sheet <asset>');
      const out = path.resolve(values.out ?? `${arg}-${values.stage ?? 'frames'}.png`);
      fs.writeFileSync(out, await assetContactSheet(project, { assetId: arg, stage: (values.stage as 'raw') ?? 'frames' }));
      console.log(out);
      return;
    }
    case 'export': {
      if (!arg) throw new Error('Usage: atelier export <asset>');
      const r = await exportAsset(project, arg);
      console.log([r.sheet, r.content, r.preview, ...r.warnings.map(w => `! ${w}`)].join('\n'));
      return;
    }
    case 'balance': {
      const client = new PixelLabClient({ apiKey: requireKey('pixellab') });
      console.log(JSON.stringify(await client.balance(), null, 2));
      return;
    }
    default:
      console.log(HELP);
      if (command && command !== 'help' && !values.help) process.exitCode = 1;
  }
}

main().catch(e => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
