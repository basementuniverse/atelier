// Direction (Phase 12): the style guide, its palette, the cameras per kind (Phase 11) and the
// reference library. Kits' look joins it in Phase 13.
import { html, useApi } from '../components/core.js';
import { StyleGuide } from './style.js';
import { AssetThumb } from './assets.js';
import { NotesCard } from '../components/notes.js';

const cam = v => [v.pitch !== undefined ? `${v.pitch}° down` : null, v.mode, v.mode === 'perspective' && v.fov ? `fov ${v.fov}°` : null, v.directions].filter(Boolean).join(' · ');

/** The camera each kind of asset is drawn and rendered at */
function Cameras() {
  const style = useApi('style');
  const views = style.data?.guide?.views;
  if (!views) return null;
  const kinds = Object.entries(views.byKind ?? {});
  return html`<div class="card">
    <h2>Cameras</h2>
    <p class="muted" style="margin-top:0">Every model render, fit and ring of directions uses the camera for the asset's kind; an asset can change it again (asset_update { view }).</p>
    <dl class="kv">
      <dt>default</dt><dd>${cam(views.default) || 'level'}</dd>
      ${kinds.map(([k, v]) => html`<dt>${k}</dt><dd>${cam(v)}</dd>`)}
    </dl>
    ${!kinds.length && html`<p class="muted">Every kind uses the default. If props or vehicles are drawn from higher up than characters, ask Claude: style_guide_update { views: { byKind: { prop: { pitch: 55 } } } }.</p>`}
  </div>`;
}

export function Direction() {
  const assets = useApi('assets', { interval: 15000 });
  const refs = (assets.data ?? []).filter(a => a.reference);
  return html`
    <h1>Direction</h1>
    <${StyleGuide} embedded />
    <div style="margin-top:16px"><${NotesCard} /></div>
    <div style="margin-top:16px"><${Cameras} /></div>
    <div class="row" style="justify-content:space-between;margin-top:24px">
      <h2 style="margin:0">References and mockups</h2>
      <a class="button" href="#/new-reference" title="Add an image to work from: a mockup, concept art, a character sheet">New reference</a>
    </div>
    <p class="muted" style="margin-top:4px">Art direction, never exported. Box or mask what you like on one to cut it out, or queue a task for variations, a turnaround or poses. New assets can be drawn from them.</p>
    ${assets.data && !refs.length && html`<p class="muted">None yet.</p>`}
    <div class="thumbs">${refs.map(a => html`<${AssetThumb} a=${a} key=${a.id} />`)}</div>
  `;
}
