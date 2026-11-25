import { useEffect, useState } from 'preact/hooks';
import { fmtUsd, runPrompt } from '../ui/common.js';
import { html, api, useApi } from '../components/core.js';
import { copyText, TaskRows } from '../components/tasks.js';

export function Queue({ embedded }) {
  const tasks = useApi('tasks', { interval: 4000 });
  const [selected, setSelected] = useState([]);
  const [budget, setBudget] = useState('');
  const [batch, setBatch] = useState();
  const [message, setMessage] = useState();
  const [error, setError] = useState();
  const all = tasks.data ?? [];
  const queued = all.filter(t => t.status === 'queued' || t.status === 'claimed');
  const forYou = all.filter(t => t.status === 'review' || t.status === 'blocked');
  const drafts = all.filter(t => t.status === 'draft');
  const finished = all.filter(t => t.status === 'done' || t.status === 'cancelled').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 20);
  const chosen = selected.filter(id => queued.some(t => t.id === id));

  useEffect(() => {
    const ids = chosen.length ? chosen : queued.filter(t => t.status === 'queued').map(t => t.id);
    if (!ids.length) return setBatch(undefined);
    let live = true;
    api(`tasks/estimate?ids=${ids.join(',')}`).then(b => live && setBatch(b.batch)).catch(() => {});
    return () => (live = false);
  }, [chosen.join(','), queued.map(t => `${t.id}:${t.rev}`).join(',')]);

  const toggle = id => setSelected(s => (s.includes(id) ? s.filter(x => x !== id) : [...s, id]));
  const move = async (from, to) => {
    if (to < 0 || to >= queued.length || from === to) return;
    const ids = queued.map(t => t.id);
    const [id] = ids.splice(from, 1);
    ids.splice(to, 0, id);
    try {
      await api('tasks/order', { method: 'POST', body: { ids } });
      await tasks.reload();
    } catch (e) {
      setError(e.message);
    }
  };
  const copy = async () => {
    const text = runPrompt(chosen, budget ? Number(budget) : undefined);
    setMessage((await copyText(text)) ? `Copied: “${text}”` : `Copy this: “${text}”`);
  };
  const batchText = batch
    ? `${fmtUsd(batch.usd)}${Object.entries(batch.units).filter(([k]) => !k.endsWith(':usd')).map(([k, v]) => ` · ${v} ${k.split(':')[1]} (${k.split(':')[0]})`).join('')}${batch.unpriced ? ` · ${batch.unpriced} without a USD figure` : ''}`
    : '';
  const over = batch && budget && batch.usd > Number(budget);

  return html`
    <div class="row" style="justify-content:space-between">
      ${embedded ? html`<span></span>` : html`<h1>Queue</h1>`}
      <a class="button primary" href="#/task/new">New task</a>
    </div>
    ${tasks.error && html`<p class="error-box">${tasks.error}</p>`}
    <div class="card">
      <h2>Queued for Claude</h2>
      ${!queued.length && html`<div class="empty-state"><img class="logo-empty" src="/atelier-logo.png" alt="Atelier" /><p class="muted">Nothing queued. Write a task here or with New task on an asset, then queue it. Claude does them in a later conversation.</p></div>`}
      ${queued.length > 0 &&
      html`<${TaskRows} tasks=${queued} selectable selected=${selected} onToggle=${toggle} draggable onMove=${move} />
        <div class="row run-bar">
          <span>${chosen.length ? `${chosen.length} selected` : 'All queued'}: estimate <strong>${batchText || '…'}</strong></span>
          <label class="row" style="gap:4px">budget $<input type="number" min="0" step="0.5" style="width:80px" value=${budget} onInput=${e => setBudget(e.target.value)} aria-label="Budget in USD" /></label>
          <button class="primary" onClick=${copy}>Copy prompt</button>
          ${over && html`<span class="warn-text">The estimate is over the budget: Claude does the tasks that fit, in this order.</span>`}
        </div>
        <p class="muted" style="margin:6px 0 0">Drag rows (or use the arrows) to set the order Claude works in. Paste the prompt into a conversation with Atelier connected. Estimates come from recent spend or list prices.</p>`}
      ${message && html`<p class="muted">${message}</p>`}
      ${error && html`<p class="error-box">${error}</p>`}
    </div>
    <div class="card" style="margin-top:16px">
      <h2>Waiting for you</h2>
      ${!forYou.length && html`<p class="muted">Nothing. Finished tasks and Claude's questions land here.</p>`}
      ${forYou.length > 0 && html`<${TaskRows} tasks=${forYou} />`}
    </div>
    ${drafts.length > 0 &&
    html`<div class="card" style="margin-top:16px">
      <h2>Drafts</h2>
      <p class="muted" style="margin-top:0">Not queued yet. Claude's suggestions start here too.</p>
      <${TaskRows} tasks=${drafts} />
    </div>`}
    ${finished.length > 0 &&
    html`<div class="card" style="margin-top:16px">
      <h2>Finished</h2>
      <${TaskRows} tasks=${finished} />
    </div>`}
  `;
}
