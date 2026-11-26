// Work (Phase 12): everything between you and Claude: waiting for you, the queue, recipe runs.
import { html } from '../components/core.js';
import { Inbox } from './inbox.js';
import { Queue } from './queue.js';
import { RunsList } from '../components/workflow.js';
import { QueueRuns } from '../components/queue-runs.js';

const TABS = [
  ['', 'Waiting for you'],
  ['queue', 'Queue'],
  ['runs', 'Recipe runs'],
];

export function SectionTabs({ base, tabs, current }) {
  return html`<nav class="tabs" aria-label="Sections">
    ${tabs.map(([id, label]) => html`<a class=${(current ?? '') === id ? 'active' : ''} href=${`#/${base}${id ? `/${id}` : ''}`}>${label}</a>`)}
  </nav>`;
}

export function Work({ tab, others }) {
  return html`
    <h1>Work</h1>
    <${SectionTabs} base="work" tabs=${TABS} current=${tab} />
    ${!tab && html`<${Inbox} embedded others=${others} />`}
    ${tab === 'queue' && html`<${QueueRuns} /><${Queue} embedded />`}
    ${tab === 'runs' &&
    html`<div class="card">
      <h2>Recipe runs</h2>
      <p class="muted" style="margin-top:0">Recipes that need no judgement run here, on the server: free ones at once, paid ones within the daily cap, waiting at each pick or review you're asked for. The rest are queued as tasks for Claude.</p>
      <${RunsList} limit=${40} />
    </div>`}
  `;
}
