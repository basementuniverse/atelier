// Home (Phase 12): what needs you, the next steps, recent work and a small spend meter.
import { html, useApi, fmtTime } from '../components/core.js';
import { fmtUsd } from '../ui/common.js';
import { RecipeBar, RunsList, SuggestionList, useRecipes } from '../components/workflow.js';

/** Today's spend against the daily cap, as a bar */
function SpendMeter({ budget }) {
  if (!budget) return null;
  const cap = budget.caps.perDayUsd;
  const today = budget.today?.usd ?? 0;
  const pct = cap ? Math.min(100, (today / cap) * 100) : 0;
  return html`<div class="card spend">
    <h2>Spend</h2>
    <div class="row" style="justify-content:space-between"><span class="stat">${fmtUsd(today)}</span><span class="muted">today${cap != null ? ` of ${fmtUsd(cap)}` : ''}</span></div>
    ${cap != null ? html`<div class="meter"><div class=${`fill${pct > 80 ? ' low' : ''}`} style=${{ width: `${pct}%` }}></div></div>` : html`<p class="muted" style="margin:4px 0 0">No daily cap: paid recipes need one to run on the server. <a href="#/settings">Set it</a>.</p>`}
    <div class="muted" style="margin-top:6px">This session ${fmtUsd(budget.session.usd)} · all time ${fmtUsd(budget.allTime.usd)} · <a href="#/settings">costs</a></div>
  </div>`;
}

export function Home({ status }) {
  const next = useApi('next', { interval: 8000 });
  const history = useApi('history?limit=12', { interval: 10000 });
  const recipes = useRecipes();
  const s = status.data;
  const list = next.data ?? [];
  // what needs you: requests and tasks, QA fails, stale exports
  const forYou = list.filter(x => x.level === 'you' || x.issue || x.id.endsWith(':export-stale'));
  const rest = list.filter(x => !forYou.includes(x));
  const empty = s && s.assets === 0;
  return html`
    <h1>${s?.project.name ?? 'Home'}</h1>
    ${empty &&
    html`<div class="empty-state">
      <img class="logo-empty" src="/atelier-logo.png" alt="Atelier" />
      <p class="muted">No assets yet. Start with <a href="#/direction">Direction</a> (the style guide and references), then <a href="#/new-asset">New asset</a>.</p>
    </div>`}
    ${next.error && html`<p class="error-box">${next.error}</p>`}
    <div class="home">
      <div class="stack">
        <div class="card">
          <h2>What needs you</h2>
          <${SuggestionList} items=${next.data && forYou} recipes=${recipes.map} onDone=${next.reload} empty="Nothing waits for you." />
        </div>
        <div class="card">
          <div class="row" style="justify-content:space-between">
            <h2 style="margin:0">Next steps</h2>
            <${RecipeBar} only=${['what-next']} onDone=${next.reload} />
          </div>
          <${SuggestionList} items=${next.data && rest} recipes=${recipes.map} onDone=${next.reload} limit=${15} empty="Every asset is at its last stage." />
        </div>
      </div>
      <div class="stack">
        <${SpendMeter} budget=${s?.budget} />
        <div class="card">
          <h2>Recent work</h2>
          ${!history.data?.length && html`<p class="muted">Nothing yet.</p>`}
          <ul class="recent">
            ${(history.data ?? []).map(
              e => html`<li key=${e.id}>
                <span class="muted nowrap">${fmtTime(e.time)}</span>
                <span>${e.op}${e.assetId ? html` · <a href=${`#/asset/${e.assetId}`}>${e.assetId}</a>` : ''}</span>
                ${e.note && html`<span class="muted clip" title=${e.note}>${e.note}</span>`}
              </li>`
            )}
          </ul>
          <a href="#/settings/history">All history</a>
        </div>
        ${(s?.runs?.running || s?.runs?.waiting) ? html`<div class="card"><h2>Recipes running</h2><${RunsList} limit=${5} compact /><a href="#/work/runs">Every run</a></div>` : null}
      </div>
    </div>
  `;
}
