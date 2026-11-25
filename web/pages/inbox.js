import { html, useApi, fmtTime } from '../components/core.js';

export function Inbox({ others = [], embedded }) {
  const open = useApi('requests?status=pending', { interval: 3000 });
  const all = useApi('requests', { interval: 10000 });
  const tasks = useApi('tasks?status=review,blocked,queued,claimed', { interval: 4000 });
  const done = (all.data ?? []).filter(r => r.status !== 'pending').slice(0, 20);
  const forYou = (tasks.data ?? []).filter(t => t.status === 'review' || t.status === 'blocked');
  const forClaude = (tasks.data ?? []).filter(t => t.status === 'queued' || t.status === 'claimed');
  const nothing = !open.data?.length && !forYou.length;
  return html`
    ${!embedded && html`<h1>Inbox</h1>`}
    ${others.map(
      i => html`<div class="notice" style="margin-bottom:12px">
        ${i.openRequests} request(s) waiting in <strong>${i.name}</strong>: <a href=${`${i.url}/#/work`}>open its inbox</a>
      </div>`
    )}
    <div class="lanes">
      <div class="card">
        <h2>Waiting for you</h2>
        ${nothing && html`<p class="muted">Nothing to do. Claude sends you links here when it needs a pick or a review, and finished tasks wait here for you to accept.</p>`}
        <table>
          ${(open.data ?? []).map(
            r => html`<tr>
              <td><a href=${`#/request/${r.id}`}>${r.title}</a></td>
              <td>${r.kind}</td>
              <td class="muted">${fmtTime(r.createdAt)}</td>
            </tr>`
          )}
          ${forYou.map(
            t => html`<tr>
              <td><a href=${`#/task/${t.id}`}>${t.title}</a></td>
              <td><span class=${`pill ${t.status}`}>${t.status === 'review' ? 'task to review' : 'Claude asks'}</span></td>
              <td class="muted">${fmtTime(t.updatedAt)}</td>
            </tr>`
          )}
        </table>
      </div>
      <div class="card">
        <h2>Queued for Claude</h2>
        ${!forClaude.length && html`<p class="muted">No tasks queued. Write one on the <a href="#/work/queue">Queue</a> page, or with New task on an asset.</p>`}
        <table>
          ${forClaude.map(
            t => html`<tr>
              <td><a href=${`#/task/${t.id}`}>${t.title}</a></td>
              <td><span class=${`pill ${t.status}`}>${t.status === 'claimed' ? (t.claimLive ? 'in progress' : 'stalled') : 'queued'}</span></td>
              <td class="muted">${t.estimate.text}</td>
            </tr>`
          )}
        </table>
        ${forClaude.length > 0 && html`<p class="muted" style="margin:8px 0 0">Ask Claude: “Using Atelier, complete the queued tasks”. The <a href="#/work/queue">Queue</a> page can copy a prompt with a budget.</p>`}
      </div>
    </div>
    ${done.length > 0 &&
    html`<div class="card" style="margin-top:16px">
      <h2>Recent requests</h2>
      <table>
        ${done.map(
          r => html`<tr>
            <td><a href=${`#/request/${r.id}`}>${r.title}</a></td>
            <td><span class=${`pill ${r.status}`}>${r.status}</span></td>
            <td class="muted">${fmtTime(r.updatedAt)}</td>
          </tr>`
        )}
      </table>
    </div>`}
  `;
}

// Assets
