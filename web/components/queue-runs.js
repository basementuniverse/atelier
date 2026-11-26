// Run the queue now (Phase 15): headless Claude Code works through the queued tasks, with only
// Atelier's tools, within a budget; its progress shows here as it goes.
import { useEffect, useState } from 'preact/hooks';
import { html, api, useApi, fmtTime } from './core.js';
import { fmtUsd } from '../ui/common.js';

const STATUS = { running: 'pending', done: 'done', failed: 'failed', stopped: 'warn' };

export function QueueRuns() {
  const work = useApi('work', { interval: 3000 });
  const [budget, setBudget] = useState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState();
  const [open, setOpen] = useState();
  const d = work.data;
  useEffect(() => {
    if (d && budget === undefined) setBudget(d.budgetUsd);
  }, [d]);
  const running = d?.runs.find(r => r.status === 'running');
  const start = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api('work', { method: 'POST', body: { budgetUsd: Number(budget) } });
      setOpen(r.id);
      work.reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const stop = async id => {
    await api(`work/${id}/stop`, { method: 'POST', body: {} }).catch(e => setError(e.message));
    work.reload();
  };
  if (!d) return html`<div class="card"><h2>Run the queue now</h2><p class="muted">${work.error ?? 'Loading…'}</p></div>`;
  const shown = open ? d.runs.find(r => r.id === open) : running ?? d.runs[0];
  return html`<div class="card stack">
    <h2 style="margin:0">Run the queue now</h2>
    <p class="muted" style="margin:0">
      Claude Code works through the ${d.queued} queued task(s) without a conversation: only Atelier's tools, within the budget below (provider spend; Claude Code's own use is billed to your Claude account).
      ${d.schedule ? ` A run also starts every day at ${d.schedule} when tasks are queued.` : ' Set work.schedule (HH:MM) on the Settings page for a nightly run.'}
    </p>
    <div class="row">
      <label class="row">Budget $<input type="number" min="0.5" step="0.5" style="width:80px" value=${budget ?? ''} onInput=${e => setBudget(e.target.value)} /></label>
      <button class="primary" disabled=${busy || !!running || !d.queued} onClick=${start} title=${d.queued ? '' : 'Nothing is queued'}>${running ? 'Running…' : 'Run the queue now'}</button>
      ${running && html`<button onClick=${() => stop(running.id)}>Stop</button>`}
    </div>
    ${error && html`<div class="error-box">${error}</div>`}
    ${shown &&
    html`<div class="stack">
      <div class="row">
        <span class=${`pill ${STATUS[shown.status]}`}>${shown.status}</span>
        <span class="muted">${fmtTime(shown.startedAt)} · ${shown.trigger} · up to ${fmtUsd(shown.budgetUsd)}${shown.costUsd != null ? ` · Claude Code ${fmtUsd(shown.costUsd)}` : ''}</span>
      </div>
      ${shown.error && html`<div class="error-box">${shown.error}</div>`}
      ${shown.summary && html`<p style="white-space:pre-wrap;margin:0">${shown.summary}</p>`}
      <pre class="work-log">${shown.log.map(l => l.text).join('\n')}</pre>
    </div>`}
    ${d.runs.length > 1 &&
    html`<details>
      <summary class="muted">Earlier runs (${d.runs.length})</summary>
      <ul>
        ${d.runs.map(r => html`<li><button class="link" onClick=${() => setOpen(r.id)}>${fmtTime(r.startedAt)}</button> <span class=${`pill ${STATUS[r.status]}`}>${r.status}</span> <span class="muted">${r.trigger}</span></li>`)}
      </ul>
    </details>`}
  </div>`;
}
