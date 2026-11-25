// Production (Phase 12): every asset on a board by stage, filtered by kind, its next step on its card.
import { useState } from 'preact/hooks';
import { html, useApi } from '../components/core.js';
import { SuggestionList, useRecipes } from '../components/workflow.js';

const STAGE_ORDER = ['concept', 'stills', 'directions', 'model', 'animated', 'checked', 'approved', 'exported'];
const LABEL = { concept: 'Concept', stills: 'Still', directions: 'Directions', model: 'Model', animated: 'Animated', checked: 'Checked', approved: 'Approved', exported: 'Exported' };

function Card({ a, recipes, onDone }) {
  const next = (a.next ?? [])[0];
  return html`<div class="board-card">
    <a class="board-thumb" href=${`#/asset/${a.id}`}>
      <div class=${`img checker${a.pixel ? ' crisp' : ''}`}>${a.thumbnail ? html`<img src=${a.thumbnail} alt="" />` : html`<span class="muted">no frames</span>`}</div>
    </a>
    <div class="row" style="justify-content:space-between">
      <a href=${`#/asset/${a.id}`}><strong>${a.id}</strong></a><span class="pill">${a.kind}</span>
    </div>
    ${a.nextStage && !next && html`<div class="muted" title=${`Next: ${a.nextStage.label}`}>needs ${a.nextStage.needs}</div>`}
    ${next && html`<${SuggestionList} items=${[next]} recipes=${recipes} onDone=${onDone} showAsset=${false} />`}
  </div>`;
}

export function Production() {
  const assets = useApi('assets', { interval: 10000 });
  const recipes = useRecipes();
  const [kind, setKind] = useState('');
  const [refs, setRefs] = useState(false);
  if (assets.error) return html`<p class="error-box">${assets.error}</p>`;
  const all = assets.data ?? [];
  const kinds = [...new Set(all.map(a => a.kind))].sort();
  const shown = all.filter(a => (!kind || a.kind === kind) && (refs || !a.reference));
  const columns = STAGE_ORDER.filter(st => shown.some(a => a.stage === st) || ['concept', 'checked', 'approved', 'exported'].includes(st));
  return html`
    <div class="row" style="justify-content:space-between">
      <h1>Production</h1>
      <div class="row">
        <select aria-label="Kind" value=${kind} onChange=${e => setKind(e.target.value)}>
          <option value="">Every kind</option>
          ${kinds.map(k => html`<option value=${k}>${k}</option>`)}
        </select>
        <label class="row" style="gap:4px"><input type="checkbox" checked=${refs} onChange=${e => setRefs(e.target.checked)} /> references</label>
        <a class="button" href="#/new-reference" title="Add an image to work from: a mockup, concept art, a character sheet">New reference</a>
        <a class="button primary" href="#/new-asset" title="Describe a new asset: the record is made now; draw it with a recipe or a queued brief">New asset</a>
      </div>
    </div>
    ${assets.data && !all.filter(a => !a.reference).length && html`<div class="empty-state"><img class="logo-empty" src="/atelier-logo.png" alt="Atelier" /><p class="muted">No assets yet. Describe one with New asset, or ask Claude for one.</p></div>`}
    <div class="board">
      ${columns.map(
        st => html`<section class="board-col" key=${st}>
          <h2>${LABEL[st]} <span class="muted">${shown.filter(a => a.stage === st).length}</span></h2>
          ${shown.filter(a => a.stage === st).map(a => html`<${Card} key=${a.id} a=${a} recipes=${recipes.map} onDone=${assets.reload} />`)}
        </section>`
      )}
    </div>
  `;
}
