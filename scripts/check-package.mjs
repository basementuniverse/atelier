#!/usr/bin/env node
/**
 * Check what `npm publish` would send, before it's sent: npm skips the
 * "prepare" build when ignore-scripts is set, and then packs a package with no
 * dist/ without complaint.
 *
 *     npm run build && npm run check:package
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const json = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32' });
const [pack] = JSON.parse(json);
const paths = new Set(pack.files.map(f => f.path));
const problems = [];

const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));

// every source file is compiled into the package, and nothing stale is left there
const compiled = walk('src').filter(f => f.endsWith('.ts') && !f.endsWith('.d.ts')).map(f => f.replace(/^src/, 'dist').replace(/\.ts$/, '.js'));
for (const f of compiled) if (!paths.has(f)) problems.push(`missing ${f}: run npm run build`);
for (const f of paths) if (f.startsWith('dist/') && f.endsWith('.js') && !compiled.includes(f)) problems.push(`stale ${f}: delete dist/ and build again`);

// what dist/ reads at run time
for (const f of ['package.json', 'README.md', 'LICENSE', '.env.example', 'docs/playbook.md', 'scripts/blender-render.py', ...walk('web')]) {
  if (!paths.has(f)) problems.push(`missing ${f}`);
}

// what must never be sent
for (const f of paths) if (/(^|\/)\.env$|^\.local\/|^test\/|\.map$|\.db$/.test(f)) problems.push(`shouldn't be packed: ${f}`);

if (problems.length) {
  console.error(`${pack.name}@${pack.version} isn't ready to publish:\n${problems.map(p => `- ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(`${pack.name}@${pack.version}: ${paths.size} files, ${Math.round(pack.size / 1024)} KB packed. Ready to publish.`);
