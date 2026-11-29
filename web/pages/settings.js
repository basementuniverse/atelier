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

/** The assistant (Phase 15): its model, effort and daily cap; and unattended runs of the queue */
function AssistantSettings({ status }) {
  const c = status.data?.config;
  const [edit, setEdit] = useState({});
  const [message, setMessage] = useState();
  const [error, setError] = useState();
  if (!c?.assistant) return null;
  const v = (k, fallback) => (edit[k] !== undefined ? edit[k] : fallback ?? '');
  const set = k => e => setEdit({ ...edit, [k]: e.target.value });
  const save = async () => {
    setError(undefined);
    try {
      const assistant = {};
      const work = {};
      if (edit.model !== undefined) assistant.model = edit.model.trim();
      if (edit.effort !== undefined) assistant.effort = edit.effort;
      if (edit.perDayUsd !== undefined) assistant.perDayUsd = Number(edit.perDayUsd);
      if (edit.budgetUsd !== undefined) work.budgetUsd = Number(edit.budgetUsd);
      if (edit.schedule !== undefined) work.schedule = edit.schedule ? edit.schedule : null;
      await api('config', { method: 'PATCH', body: { assistant, work } });
      setMessage('Saved.');
      setEdit({});
      status.reload();
    } catch (e) {
      setError(e.message);
    }
  };
  return html`<div class="card stack">
    <h2>Assistant and queue runs</h2>
    ${!c.assistantKey && html`<p class="muted" style="margin:0">The assistant (Ask Claude) needs <code>ANTHROPIC_API_KEY</code> in Atelier's .env: see Setup, Anthropic.</p>`}
    <label class="row">Model <input value=${v('model', c.assistant.model)} onInput=${set('model')} style="width:170px" /></label>
    <label class="row">Effort <select value=${v('effort', c.assistant.effort)} onChange=${set('effort')}>${['low', 'medium', 'high', 'xhigh', 'max'].map(e => html`<option value=${e}>${e}</option>`)}</select></label>
    <label class="row">Assistant per day, USD <input type="number" min="0" step="0.5" value=${v('perDayUsd', c.assistant.perDayUsd)} onInput=${set('perDayUsd')} style="width:100px" /></label>
    <label class="row">Queue run budget, USD <input type="number" min="0.5" step="0.5" value=${v('budgetUsd', c.work.budgetUsd)} onInput=${set('budgetUsd')} style="width:100px" /></label>
    <label class="row">Run the queue daily at <input type="time" value=${v('schedule', c.work.schedule)} onInput=${set('schedule')} /></label>
    <p class="muted" style="margin:0">The assistant's own API use is billed by the API and counted in the ledger as "anthropic". A queue run is Claude Code working with no conversation open (Work → Queue); the daily time applies to this machine only, and an empty one turns it off.</p>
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
    html`<div class="grid" style="margin-bottom:16px"><${Budgets} status=${status} /><${AssistantSettings} status=${status} /><${Notifications} /></div>
      <${Dashboard} status=${status} embedded />`}
    ${tab === 'history' && html`<${History} assetId=${assetId} key=${assetId} embedded />`}
  `;
}
