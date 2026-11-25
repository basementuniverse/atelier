// Settings and costs (Phase 12): keys, budgets (the daily cap paid recipes need), balances, the ledger,
// notifications, and History.
import { useState } from 'preact/hooks';
import { html, api } from '../components/core.js';
import { Dashboard } from './dashboard.js';
import { History } from './history.js';
import { SectionTabs } from './work.js';
import { notificationsOn, setNotifications } from '../components/workflow.js';

function Budgets({ status }) {
  const caps = status.data?.config?.budgets;
  const [day, setDay] = useState();
  const [session, setSession] = useState();
  const [message, setMessage] = useState();
  const [error, setError] = useState();
  if (!caps) return null;
  const val = (v, fallback) => (v !== undefined ? v : fallback ?? '');
  const save = async () => {
    setError(undefined);
    try {
      const num = v => (v === '' || v === undefined ? null : Number(v));
      const budgets = {};
      if (day !== undefined) budgets.perDayUsd = num(day);
      if (session !== undefined) budgets.perSessionUsd = num(session);
      await api('config', { method: 'PATCH', body: { budgets } });
      setMessage('Saved.');
      status.reload();
    } catch (e) {
      setError(e.message);
    }
  };
  return html`<div class="card stack">
    <h2>Budgets</h2>
    <label class="row">Per day, USD <input type="number" min="0" step="0.5" value=${val(day, caps.perDayUsd)} onInput=${e => setDay(e.target.value)} style="width:100px" /></label>
    <label class="row">Per session, USD <input type="number" min="0" step="0.5" value=${val(session, caps.perSessionUsd)} onInput=${e => setSession(e.target.value)} style="width:100px" /></label>
    <p class="muted" style="margin:0">Paid recipes run on the server only with a daily cap. Empty removes a cap. Units per provider and USD rates stay in atelier.json (budgets.perDayUnits, usdPerUnit).</p>
    <div class="row"><button class="primary" onClick=${save}>Save</button>${message && html`<span class="muted">${message}</span>`}</div>
    ${error && html`<p class="error-box">${error}</p>`}
  </div>`;
}

function Notifications() {
  const [on, setOn] = useState(notificationsOn());
  const supported = typeof Notification !== 'undefined';
  return html`<div class="card stack">
    <h2>Notifications</h2>
    <p class="muted" style="margin:0">While this page is open: when a task is ready for review or Claude asks something, and when a recipe run finishes.</p>
    ${supported
      ? html`<label class="row"><input type="checkbox" checked=${on} onChange=${async e => setOn(await setNotifications(e.target.checked))} /> Notify me</label>
          ${Notification.permission === 'denied' && html`<p class="muted" style="margin:0">The browser blocks them for this page: allow them in its site settings.</p>`}`
      : html`<p class="muted">This browser has no notifications.</p>`}
  </div>`;
}

export function Settings({ status, tab, assetId }) {
  return html`
    <h1>Settings and costs</h1>
    <${SectionTabs} base="settings" tabs=${[['', 'Costs and keys'], ['history', 'History']]} current=${tab} />
    ${!tab &&
    html`<div class="grid" style="margin-bottom:16px"><${Budgets} status=${status} /><${Notifications} /></div>
      <${Dashboard} status=${status} embedded />`}
    ${tab === 'history' && html`<${History} assetId=${assetId} key=${assetId} embedded />`}
  `;
}
