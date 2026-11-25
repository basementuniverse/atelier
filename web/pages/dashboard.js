import { useState } from 'preact/hooks';
import { fmtUsd, unitsText } from '../ui/common.js';
import { BalanceList } from '../ui/meters.js';
import { html, useApi, fmtTime } from '../components/core.js';

export function Dashboard({ status, embedded }) {
  const s = status.data;
  const jobs = useApi('jobs?limit=15', { interval: 5000 });
  const ledger = useApi('ledger?limit=15', { interval: 10000 });
  if (!s) return html`<p class="muted">Loading…</p>`;
  const b = s.budget;
  return html`
    ${!embedded && html`<h1>Dashboard</h1>`}
    <div class="grid">
      <div class="card">
        <h2>This session</h2>
        <div class="stat">${fmtUsd(b.session.usd)}</div>
        <div class="muted">${b.session.calls} paid call(s) · ${unitsText(b.session.units)}</div>
        <div class="muted" style="margin-top:6px">
          Cap: ${b.caps.perSessionUsd != null ? fmtUsd(b.caps.perSessionUsd) : 'none'}
          ${Object.entries(b.caps.perSessionUnits).map(([k, v]) => html` · ${k} ≤ ${v}`)}
        </div>
        ${b.exceeded.length > 0 && html`<p class="error-box">Reached: ${b.exceeded.join(', ')}</p>`}
      </div>
      <div class="card">
        <h2>Today</h2>
        <div class="stat">${fmtUsd(b.today?.usd)}</div>
        <div class="muted">${b.today?.calls ?? 0} paid call(s) · ${unitsText(b.today?.units)}</div>
        <div class="muted" style="margin-top:6px">
          Cap: ${b.caps.perDayUsd != null ? fmtUsd(b.caps.perDayUsd) : 'none'}
          ${Object.entries(b.caps.perDayUnits ?? {}).map(([k, v]) => html` · ${k} ≤ ${v}`)}
        </div>
        ${b.run && html`<div class="muted" style="margin-top:6px">Queue run: ${fmtUsd(b.run.spent.usd)} of ${fmtUsd(b.run.budgetUsd)}</div>`}
      </div>
      <div class="card">
        <h2>All time</h2>
        <div class="stat">${fmtUsd(b.allTime.usd)}</div>
        <div class="muted">${b.allTime.calls} paid call(s) · ${unitsText(b.allTime.units)}</div>
        <p class="muted" style="margin:6px 0 0">USD for credits and generations uses budgets.usdPerUnit in atelier.json.</p>
      </div>
      <div class="card">
        <h2>Providers</h2>
        <dl class="kv">
          ${Object.entries(s.keys).map(([k, v]) => html`<dt>${k}</dt><dd>${v ? 'key set' : html`<span class="muted">no key</span>`}</dd>`)}
        </dl>
      </div>
      <div class="card">
        <h2>Work</h2>
        <dl class="kv">
          <dt>Assets</dt><dd><a href="#/production">${s.assets}</a></dd>
          <dt>Pending jobs</dt><dd>${s.pendingJobs}</dd>
          <dt>Open requests</dt><dd><a href="#/work">${s.openRequests}</a></dd>
          <dt>Tasks</dt><dd><a href="#/work/queue">${s.tasks?.queued ?? 0} queued · ${s.tasks?.waiting ?? 0} for you</a></dd>
          <dt>Render</dt><dd>${s.style.render} · ${s.style.projection}</dd>
        </dl>
      </div>
    </div>
    <${Balances} />
    <div class="grid" style="margin-top:16px;grid-template-columns:repeat(auto-fill,minmax(480px,1fr))">
      <div class="card">
        <h2>Recent jobs</h2>
        <table>
          <tr><th>Job</th><th>Asset</th><th>Kind</th><th>Provider</th><th>Status</th></tr>
          ${(jobs.data ?? []).map(
            j => html`<tr>
              <td title=${fmtTime(j.createdAt)}>${j.id}</td>
              <td><a href=${`#/asset/${j.assetId}`}>${j.assetId}</a></td>
              <td>${j.kind}</td>
              <td>${j.provider}</td>
              <td><span class=${`pill ${j.status}`} title=${j.error ?? ''}>${j.status}</span></td>
            </tr>`
          )}
        </table>
      </div>
      <div class="card">
        <h2>Cost ledger</h2>
        <table>
          <tr><th>When</th><th>Provider</th><th>Op</th><th>Amount</th><th>USD</th></tr>
          ${(ledger.data ?? []).map(
            e => html`<tr>
              <td>${fmtTime(e.time)}</td>
              <td>${e.provider}</td>
              <td>${e.op}${e.assetId ? html` · <a href=${`#/asset/${e.assetId}`}>${e.assetId}</a>` : ''}</td>
              <td>${Math.round(e.amount * 1000) / 1000} ${e.unit}</td>
              <td>${e.usd == null ? '—' : fmtUsd(e.usd)}${e.estimated ? '*' : ''}</td>
            </tr>`
          )}
        </table>
      </div>
    </div>
  `;
}

/** One bar per provider meter: what's left of the allowance (checking is free at every provider) */
export function Balances() {
  const [path, setPath] = useState('balance');
  const balance = useApi(path);
  const refresh = () => (path === 'balance' ? setPath('balance?refresh=1') : balance.reload());
  return html`
    <div class="card" style="margin-top:16px">
      <div class="row" style="justify-content:space-between">
        <h2 style="margin:0">Balances</h2>
        <button onClick=${refresh}>Refresh</button>
      </div>
      ${balance.error && html`<p class="error-box">${balance.error}</p>`}
      ${!balance.data && !balance.error && html`<p class="muted">Checking…</p>`}
      ${balance.data && html`<${BalanceList} list=${balance.data} />`}
    </div>
  `;
}

// Inbox
