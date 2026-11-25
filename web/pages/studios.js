// Studios (Phase 12): the Model page, Motions, Joints and (Phase 13) Character Studio's kits in one place.
import { html, useApi } from '../components/core.js';

export function Studios() {
  const assets = useApi('assets');
  const motions = useApi('motions');
  const kits = useApi('kits');
  const list = (assets.data ?? []).filter(a => !a.reference);
  const characters = list.filter(a => a.kind === 'character');
  const pick = (base, items) => html`<select aria-label="Asset" onChange=${e => e.target.value && (location.hash = `#/studio/${base}/${encodeURIComponent(e.target.value)}`)}>
    <option value="">Choose an asset…</option>
    ${items.map(a => html`<option value=${a.id}>${a.id} (${a.kind})</option>`)}
  </select>`;
  return html`
    <h1>Studios</h1>
    <div class="grid studios">
      <div class="card stack">
        <h2>Model</h2>
        <p class="muted" style="margin:0">An asset's 3D model: the orbit view, its fit to the still, the ring of directions, the box editor and the rig.</p>
        ${pick('model', list)}
      </div>
      <div class="card stack">
        <h2>Motions</h2>
        <p class="muted" style="margin:0">The game's and the shared library's 3D motions: preview on the mannequin or a character, trim, loop, mirror, speed; import BVH, FBX, GLB and VRMA.</p>
        <span class="muted">${motions.data ? `${motions.data.motions.length} motion(s)` : ''}</span>
        <a class="button" href="#/studio/motions">Open Motions</a>
      </div>
      <div class="card stack">
        <h2>Joints</h2>
        <p class="muted" style="margin:0">A character's skeleton on each direction's still, and a motion's keyframes, frame by frame.</p>
        ${characters.length ? pick('joints', characters) : html`<span class="muted">No characters yet.</span>`}
      </div>
      <div class="card stack">
        <h2>Character Studio</h2>
        <p class="muted" style="margin:0">Kits: bodies, a head and slots for parts, placed on every frame from the rig, the head locked the same in every frame. Ask Claude for one with kit_create.</p>
        ${kits.data?.length ? kits.data.map(k => html`<a class="button" href=${`#/studio/${encodeURIComponent(k.id)}`}>${k.id} <span class="muted">${k.parts} parts</span></a>`) : html`<span class="muted">No kits yet.</span>`}
      </div>
    </div>
  `;
}
