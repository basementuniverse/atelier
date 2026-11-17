// The queue plan (task_list in a widget): the batch with estimates, ticks and a
// budget; Run selected starts the run in the conversation.
import { useState } from 'preact/hooks';
import { html, fmtUsd } from './common.js';

/**
 * rows: [{ id, title, kind, assetId, status, mode, ready, usd (number | null), estimate (text) }]
 * onRun(ids, budgetUsd) resolves or throws.
 */
export function QueuePlan({ rows, budgetUsd, onRun, disabled, queueUrl }) {
  const runnable = rows.filter(r => r.ready && r.status === 'queued');
  const [selected, setSelected] = useState(runnable.map(r => r.id));
  const [budget, setBudget] = useState(budgetUsd != null ? String(budgetUsd) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState();
  const toggle = id => setSelected(s => (s.includes(id) ? s.filter(x => x !== id) : [...s, id]));
  const chosen = rows.filter(r => selected.includes(r.id));
  const priced = chosen.filter(r => r.usd != null);
  const total = priced.reduce((t, r) => t + r.usd, 0);
  const cap = budget ? Number(budget) : undefined;
  // which ticked tasks fit, in queue order, as the run will decide
  let left = cap;
  const fits = new Map(
    chosen.map(r => {
      if (left === undefined || r.usd == null) return [r.id, undefined];
      const ok = r.usd <= left;
      if (ok) left -= r.usd;
      return [r.id, ok];
    })
  );
  const run = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await onRun(chosen.map(r => r.id), cap);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  if (!rows.length) return html`<p class="muted">Nothing is queued. Tasks are written on the Queue page of the web app.</p>`;
  return html`<div class="stack queue-plan">
    <table class="tasks">
      <tr><th></th><th>Task</th><th>Estimate</th><th></th></tr>
      ${rows.map(
        r => html`<tr class=${r.ready && r.status === 'queued' ? '' : 'muted'}>
          <td><input type="checkbox" aria-label=${`Include ${r.title}`} disabled=${disabled || !r.ready || r.status !== 'queued'} checked=${selected.includes(r.id)} onChange=${() => toggle(r.id)} /></td>
          <td>
            <strong>${r.title}</strong>
            <div class="muted">${r.kind}${r.assetId ? ` · ${r.assetId}` : ''} · ${r.mode}${!r.ready ? ' · waiting on another task' : ''}${r.status !== 'queued' ? ` · ${r.status}` : ''}</div>
          </td>
          <td title=${r.estimate}>${r.usd != null ? fmtUsd(r.usd) : html`<span class="muted">unpriced</span>`}</td>
          <td>${fits.get(r.id) === false ? html`<span class="warn-text">over budget</span>` : ''}</td>
        </tr>`
      )}
    </table>
    <div class="row run-bar">
      <span>${chosen.length} selected · estimate <strong>${fmtUsd(total)}</strong>${chosen.length > priced.length ? ` + ${chosen.length - priced.length} unpriced` : ''}</span>
      <label class="row" style="gap:4px">budget $<input type="number" min="0" step="0.5" style="width:80px" value=${budget} disabled=${disabled} onInput=${e => setBudget(e.target.value)} aria-label="Budget in USD" /></label>
      <button type="button" class="primary" disabled=${disabled || busy || !chosen.length} onClick=${run}>Run selected</button>
      ${queueUrl && html`<a class="muted" href=${queueUrl} target="_blank" rel="noreferrer">Queue page</a>`}
    </div>
    <p class="muted" style="margin:0">Estimates come from recent spend or list prices. Claude works in this order and stops before a task that won't fit the budget.</p>
    ${error && html`<p class="error-box">${error}</p>`}
  </div>`;
}
