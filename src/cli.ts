#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './mcp/server.js';
import { Project } from './core/project.js';
import { createEnvFile, envFileExposed, envFilePath, keyStatus, loadEnv, log } from './core/env.js';
import { assetContactSheet, normaliseAsset } from './core/ops.js';
import { budgetStatus } from './core/costs.js';
import { balances, formatBalances } from './core/balance.js';
import { formatIssues, qaReport } from './core/qa.js';
import { exportAsset, exportProject } from './export/export.js';
import { IMAGE_PROVIDERS, Providers, type ImageProviderName } from './providers/registry.js';
import { startWebServer } from './web/server.js';
import { pageUrl } from './web/access.js';
import { defaultPort, findServing } from './web/registry.js';

// node:sqlite is stable enough for us; keep its ExperimentalWarning off stderr
process.removeAllListeners('warning');
process.on('warning', w => {
  if (w.name === 'ExperimentalWarning' && /SQLite/i.test(w.message)) return;
  console.error(w);
});

const HELP = `atelier — game art MCP server

Usage:
  atelier mcp      [--project <dir>]      Run the MCP server on stdio (and the web app)
  atelier web      [--project <dir>] [--port n]   Run only the companion web app
  atelier env      Create the credentials file if there's none, and say where it is
  atelier init     [--project <dir>] [--render pixel|painted|prerendered-3d] [--mirror flip|generate]
  atelier status   [--project <dir>]
  atelier normalise <asset> [--project <dir>]
  atelier sheet     <asset> [--project <dir>] [--out file.png] [--stage raw|frames]
  atelier qa        <asset> [--project <dir>]
  atelier export    <asset> [--project <dir>]
  atelier export-project [--project <dir>]
  atelier usage     [--project <dir>]     Spend and budget caps
  atelier balance   [pixellab|ludo|openai] [--json]   What's left at each provider
  atelier work      [--project <dir>] [--budget <usd>]   Work through the queued tasks with headless Claude Code

The project defaults to $ATELIER_PROJECT, then the current directory.
API keys are read from ${envFilePath()}`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      project: { type: 'string', short: 'p' },
      render: { type: 'string' },
      mirror: { type: 'string' },
      json: { type: 'boolean' },
      out: { type: 'string', short: 'o' },
      port: { type: 'string' },
      stage: { type: 'string' },
      budget: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  loadEnv();
  const [command, arg] = positionals;
  const root = path.resolve(values.project ?? process.env.ATELIER_PROJECT ?? process.cwd());
  const project = new Project(root);
  if ((command === 'mcp' || command === 'web' || command === 'work') && project.isInitialised()) {
    try {
      for (const s of project.ignoredSettings()) log(`ignored: ${s}`);
    } catch {
      // a broken atelier.json is reported by whatever needs it
    }
  }

  switch (command) {
    case 'env': {
      const { file, created } = createEnvFile();
      console.log(`${created ? 'Created' : 'Already there:'} ${file}${created ? '\nPaste your API keys into it, then restart the MCP server.' : ''}`);
      if (!created && envFileExposed(file)) console.error(`Other users of this machine can read it. Run: chmod 600 ${JSON.stringify(file)}`);
      return;
    }
    case 'mcp': {
      const server = createServer(root, { startWeb: true });
      await server.connect(new StdioServerTransport());
      log(`MCP server running for ${root}`);
      return;
    }
    case 'work': {
      // an unattended run of the queue (Phase 15): progress here, results on the Work page
      const { startWork } = await import('./core/work.js');
      const budgetUsd = values.budget ? Number(values.budget) : undefined;
      if (budgetUsd !== undefined && !(budgetUsd > 0)) throw new Error('--budget takes a positive number of USD');
      const { run, done } = await startWork(project, { budgetUsd, trigger: 'cli', onLine: line => console.log(line) });
      const stop = () => void import('./core/work.js').then(w => w.stopWork(project, run.id));
      process.once('SIGINT', stop);
      const finished = await done;
      if (finished.summary) console.log(`\n${finished.summary}`);
      if (finished.error) console.error(`\n${finished.error}`);
      process.exitCode = finished.status === 'done' ? 0 : 1;
      return;
    }
    case 'web': {
      project.assertInitialised();
      const existing = await findServing(root);
      if (existing && !values.port) {
        console.log(`The web app for ${root} is already running: ${pageUrl(existing.url, root)} (started by ${existing.kind === 'web' ? '`atelier web`' : 'the MCP server'})`);
        return;
      }
      const port = values.port ? Number(values.port) : (project.config().web.port ?? defaultPort(root));
      const web = await startWebServer(project, new Providers(), { port, kind: 'web' });
      console.log(`Atelier web app for ${root}: ${pageUrl(web.url, root)}  (Ctrl+C to stop)`);
      for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => web.close().then(() => process.exit(0)));
      return;
    }
    case 'qa': {
      if (!arg) throw new Error('Usage: atelier qa <asset>');
      const r = await qaReport(project, arg);
      console.log(`${arg}: ${r.status.toUpperCase()} (${r.stage})\n${formatIssues(r.issues) || 'No issues.'}`);
      if (r.status === 'fail') process.exitCode = 1;
      return;
    }
    case 'export-project': {
      const r = await exportProject(project);
      console.log([`${r.content} (${r.items.length} items)`, ...r.skipped.map(s => `- skipped ${s.assetId}: ${s.reason}`)].join('\n'));
      return;
    }
    case 'usage': {
      const b = budgetStatus(project);
      console.log(JSON.stringify({ allTime: b.allTime, caps: b.caps, ledger: project.db().ledger({ limit: 20 }) }, null, 2));
      return;
    }
    case 'init': {
      if (values.mirror && !['flip', 'generate'].includes(values.mirror)) throw new Error('--mirror is flip or generate');
      const { created } = project.init({ render: values.render as 'pixel' | undefined, mirror: values.mirror as 'flip' | undefined });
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
      const providers = new Providers();
      const names = arg ? [arg as ImageProviderName] : IMAGE_PROVIDERS.filter(n => providers.has(n));
      for (const n of names) if (!IMAGE_PROVIDERS.includes(n)) throw new Error(`Unknown provider "${n}"`);
      if (!names.length) throw new Error(`No provider keys are set in ${envFilePath()}`);
      const list = await balances(providers, names, { project: project.isInitialised() ? project : undefined });
      console.log(values.json ? JSON.stringify(list, null, 2) : formatBalances(list));
      if (list.some(b => 'error' in b)) process.exitCode = 1;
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
