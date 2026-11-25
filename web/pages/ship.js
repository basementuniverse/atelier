// Ship (Phase 12): each asset's export state, the combined export, and the export preview.
import { useState } from 'preact/hooks';
import { html, api, useApi, fmtTime } from '../components/core.js';

export function Ship() {
  const assets = useApi('assets', { interval: 10000 });
  const [busy, setBusy] = useState();
  const [message, setMessage] = useState();
  const [error, setError] = useState();
  const list = (assets.data ?? []).filter(a => !a.reference);
  const run = async (key, what) => {
    setBusy(key);
    setError(undefined);
    setMessage(undefined);
    try {
      setMessage(await what());
      await assets.reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(undefined);
    }
  };
  const one = a => run(a.id, async () => {
    const r = await api(`assets/${encodeURIComponent(a.id)}/export`, { method: 'POST', body: {} });
    return `${a.id}: ${r.sheet}${r.warnings.length ? ` (${r.warnings.join('; ')})` : ''}`;
  });
  const all = () => run('all', async () => {
    const r = await api('export', { method: 'POST', body: {} });
    return `Exported ${r.exported.length} asset(s) into ${r.content}${r.skipped.length ? `; skipped ${r.skipped.map(s => `${s.assetId} (${s.reason})`).join(', ')}` : ''}`;
  });
  const state = a => (!a.export?.exported ? 'not exported' : a.export.stale ? 'stale' : 'up to date');
  return html`
    <div class="row" style="justify-content:space-between">
      <h1>Ship</h1>
      <button class="primary" disabled=${!!busy} title="Export every asset that has frames and write the combined content list" onClick=${all}>${busy === 'all' ? 'Exporting…' : 'Export everything'}</button>
    </div>
    ${message && html`<p class="notice">${message}</p>`}
    ${error && html`<p class="error-box">${error}</p>`}
    <div class="card">
      <table class="ship">
        <tr><th>Asset</th><th>Stage</th><th>Status</th><th>Export</th><th>Changed since</th><th></th></tr>
        ${list.map(
          a => html`<tr key=${a.id}>
            <td><a href=${`#/asset/${a.id}/export`}>${a.id}</a> <span class="muted">${a.kind}</span></td>
            <td>${a.stageLabel ?? a.stage}</td>
            <td><span class=${`pill ${a.status}`}>${a.status}</span></td>
            <td><span class=${`pill ${state(a) === 'up to date' ? 'done' : state(a) === 'stale' ? 'warn' : ''}`}>${state(a)}</span>${a.export?.exported ? html` <span class="muted">${fmtTime(a.export.exportedAt)}</span>` : ''}</td>
            <td class="clip" title=${a.export?.changesSince?.join('\n') ?? ''}>${a.export?.changesSince?.slice(0, 2).join('; ') ?? ''}</td>
            <td class="row">
              <button disabled=${!!busy} onClick=${() => one(a)}>${busy === a.id ? 'Exporting…' : 'Export'}</button>
              ${a.export?.exported && a.kind !== 'tileset' && html`<a class="button" href=${`#/ship/${encodeURIComponent(a.id)}`}>Preview</a>`}
            </td>
          </tr>`
        )}
      </table>
      ${assets.data && !list.length && html`<p class="muted">No assets yet.</p>`}
    </div>
  `;
}
