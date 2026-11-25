import { html, useApi } from '../components/core.js';

export function AssetThumb({ a }) {
  return html`<a class="thumb" href=${`#/asset/${a.id}`}>
    <div class=${`img checker${a.pixel ? ' crisp' : ''}`}>${a.thumbnail ? html`<img src=${a.thumbnail} alt="" />` : html`<span class="muted">no frames</span>`}</div>
    <div class="row" style="justify-content:space-between;margin-top:6px">
      <strong>${a.id}</strong>${a.reference ? html`<span class="pill">${a.kind}</span>` : html`<span class=${`pill ${a.status}`}>${a.status}</span>`}
    </div>
    ${a.reference
      ? html`<div class="muted clip" title=${a.description}>${a.description}</div>`
      : html`<div class="muted">${a.canvas.width}×${a.canvas.height} · ${a.animations.length} anim · ${a.directions.length} dir${a.references.length ? ' · from a reference' : ''}</div>`}
    ${a.export?.stale && html`<div class="stale" title=${a.export.changesSince.join('\n')}>changed since export</div>`}
  </a>`;
}

export function Assets() {
  const assets = useApi('assets', { interval: 10000 });
  if (assets.error) return html`<p class="error-box">${assets.error}</p>`;
  const list = assets.data ?? [];
  const refs = list.filter(a => a.reference);
  return html`
    <div class="row" style="justify-content:space-between">
      <h1>Assets</h1>
      <a class="button primary" href="#/new-asset" title="Describe a new asset: the record is made now, the drawing is queued for Claude">New asset</a>
    </div>
    ${assets.data && !list.filter(a => !a.reference).length && html`<div class="empty-state"><img class="logo-empty" src="/atelier-logo.png" alt="Atelier" /><p class="muted">No assets yet. Describe one with New asset, or ask Claude for one.</p></div>`}
    <div class="thumbs">${list.filter(a => !a.reference).map(a => html`<${AssetThumb} a=${a} key=${a.id} />`)}</div>
    <div class="row" style="justify-content:space-between;margin-top:24px">
      <h2 style="margin:0">References and mockups</h2>
      <a class="button" href="#/new-reference" title="Add an image to work from: a mockup, concept art, a character sheet">New reference</a>
    </div>
    <p class="muted" style="margin-top:4px">Art direction, never exported. Box or mask what you like on one to cut it out, or queue a task for variations, a turnaround or poses. New assets can be drawn from them.</p>
    ${!refs.length && html`<p class="muted">None yet.</p>`}
    <div class="thumbs">${refs.map(a => html`<${AssetThumb} a=${a} key=${a.id} />`)}</div>
  `;
}
