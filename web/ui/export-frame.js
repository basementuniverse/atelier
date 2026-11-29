// The export preview's own document (buildExportFrame in src/mcp/apps.ts): the web app shows it in a
// sandboxed frame, since it runs code from the game's node_modules, which mustn't reach the web app's
// API or its token. The page sends the bundle; this sends back its height.
import { render } from 'preact';
import { html } from './common.js';
import { ExportPlayer } from './export-player.js';

const root = document.getElementById('app');

addEventListener('message', e => {
  if (e.source !== parent || e.data?.type !== 'atelier-export') return;
  render(html`<${ExportPlayer} bundle=${e.data.bundle} />`, root);
});

new ResizeObserver(() => parent.postMessage({ type: 'atelier-export-size', height: Math.ceil(root.getBoundingClientRect().height) }, '*')).observe(root);
parent.postMessage({ type: 'atelier-export-ready' }, '*');
