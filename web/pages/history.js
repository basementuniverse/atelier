import { useState } from 'preact/hooks';
import { html, useApi, fmtTime, fmtCost } from '../components/core.js';

/** Provenance: every generation and operation, newest first. The ids are what asset_revert takes. */
export function History({ assetId, embedded }) {
  const history = useApi(assetId ? `history?assetId=${encodeURIComponent(assetId)}` : 'history', { interval: 10000 });
  const assets = useApi('assets');
  const [op, setOp] = useState('');
  const [search, setSearch] = useState('');
  const entries = history.data ?? [];
  const ops = [...new Set(entries.map(e => e.op))].sort();
  const words = search.toLowerCase();
  const shown = entries.filter(e => (!op || e.op === op) && (!words || `${e.id} ${e.op} ${e.note ?? ''} ${e.provider ?? ''} ${e.task ?? ''}`.toLowerCase().includes(words)));
  return html`
    ${!embedded && html`<h1>History</h1>`}
    <div class="row" style="margin-bottom:12px">
      ${!(embedded && assetId) && html`<select aria-label="Asset" value=${assetId ?? ''} onChange=${e => (location.hash = e.target.value ? `#/settings/history/${encodeURIComponent(e.target.value)}` : '#/settings/history')}>
        <option value="">Every asset</option>
        ${(assets.data ?? []).map(a => html`<option value=${a.id}>${a.id}</option>`)}
      </select>`}
      <select aria-label="Operation" value=${op} onChange=${e => setOp(e.target.value)}>
        <option value="">Every operation</option>
        ${ops.map(o => html`<option value=${o}>${o}</option>`)}
      </select>
      <input type="text" aria-label="Search" placeholder="Search notes and ids" value=${search} onInput=${e => setSearch(e.target.value)} />
      <span class="muted">${shown.length} of the latest ${entries.length}</span>
    </div>
    ${history.error && html`<p class="error-box">${history.error}</p>`}
    <div class="card">
      ${history.data && !shown.length && html`<p class="muted">Nothing here yet.</p>`}
      ${shown.length > 0 &&
      html`<table class="history-table">
        <tr><th>When</th><th>Operation</th><th>Asset</th><th>Provider</th><th>Note</th><th>Cost</th><th>Task</th><th>Id</th></tr>
        ${shown.map(
          e => html`<tr>
            <td style="white-space:nowrap">${fmtTime(e.time)}</td>
            <td>${e.op}</td>
            <td>${e.assetId ? html`<a href=${`#/asset/${e.assetId}`}>${e.assetId}</a>` : ''}</td>
            <td>${e.provider ?? ''}</td>
            <td title=${e.affectsExport === false ? "Leaves the export as it was" : ''}>${e.note ?? ''}</td>
            <td style="white-space:nowrap">${fmtCost(e.cost)}</td>
            <td class="mono">${e.task ? html`<a href=${`#/task/${e.task}`}>${e.task}</a>` : ''}</td>
            <td class="mono">${e.id}</td>
          </tr>`
        )}
      </table>`}
    </div>
  `;
}

// Style guide
