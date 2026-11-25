import { ExportPlayer } from '../ui/export-player.js';
import { html, useApi, fmtTime } from '../components/core.js';

export function ExportPage({ assetId }) {
  const bundle = useApi(`assets/${encodeURIComponent(assetId)}/export-preview`);
  return html`
    <div class="row" style="margin-bottom:12px">
      <a class="back" href=${`#/asset/${encodeURIComponent(assetId)}`} title="Back to the asset" aria-label="Back to the asset">‹</a>
      <h1 style="margin:0">${assetId}: export preview</h1>
    </div>
    <p class="muted" style="margin-top:0">
      The exported content list (exports/${assetId}/${assetId}.content.json), loaded through content-manager → texture-atlas → sprite, as the game loads it.
      ${bundle.data?.exportedAt && ` Exported ${fmtTime(bundle.data.exportedAt)}.`}
      ${bundle.data && ` Packages: ${bundle.data.scripts.map(s => `${s.name} (${s.from})`).join(', ')}.`}
    </p>
    ${bundle.error && html`<p class="error-box">${bundle.error}</p>`}
    ${!bundle.data && !bundle.error && html`<p class="muted">Loading…</p>`}
    ${bundle.data && html`<div class="card"><${ExportPlayer} bundle=${bundle.data} /></div>`}
  `;
}

// History
