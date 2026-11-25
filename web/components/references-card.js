import { useState } from 'preact/hooks';
import { html, api } from './core.js';

/**
 * `target` is what the markup is for: { task } (a task view, opened from the Task page), { request } (an
 * annotate or look request), or nothing (a new task). `initial` is { stage, anim, dir, frame } to open on.
 */
/**
 * On a reference or a mockup: its images with the ref: spec each one goes by (labels editable), and the
 * assets drawn from it. On any other asset: the references it's drawn from, which Claude sends with every
 * generation of it that names none.
 */
export function ReferencesCard({ d, library, onChange }) {
  const asset = d.asset;
  const isRef = asset.kind === 'reference' || asset.kind === 'scene';
  const [labels, setLabels] = useState();
  const [error, setError] = useState();
  const [busy, setBusy] = useState(false);
  const patch = async body => {
    setBusy(true);
    setError(undefined);
    try {
      await api(`assets/${asset.id}`, { method: 'PATCH', body });
      setLabels(undefined);
      await onChange();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  if (isRef) {
    const images = d.images ?? [];
    if (!images.length) return null;
    const editing = labels ?? images.map(i => i.label);
    const dirty = labels && labels.some((l, i) => l !== images[i].label);
    return html`<div class="card stack" style="margin-bottom:12px">
      <div class="row" style="justify-content:space-between">
        <h2 style="margin:0">Images</h2>
        <span class="muted">${d.usedBy?.length ? html`Drawn from by ${d.usedBy.map((u, i) => html`${i ? ', ' : ''}<a href=${`#/asset/${u}`}>${u}</a>`)}` : 'No asset is drawn from it yet: pick it in New asset, or on an asset under "Drawn from".'}</span>
      </div>
      <div class="row ref-images">
        ${images.map(
          (im, i) => html`<figure class="ref">
            <img class="checker" src=${im.url} alt=${im.label} />
            <figcaption class="stack" style="gap:2px">
              ${asset.kind === 'reference'
                ? html`<input type="text" value=${editing[i]} aria-label=${`Label of image ${i + 1}`} onInput=${e => setLabels(editing.map((l, j) => (j === i ? e.target.value.trim().toLowerCase().replace(/[^a-z0-9-_]+/g, '-') : l)))} />`
                : ''}
              <code class="muted" title="How Claude and other assets point at this image">ref:${asset.id}/${editing[i]}</code>
            </figcaption>
          </figure>`
        )}
      </div>
      ${dirty && html`<div class="row"><button class="primary" disabled=${busy} onClick=${() => patch({ reference: { labels: editing } })}>Save labels</button><button class="link" onClick=${() => setLabels(undefined)}>Undo</button></div>`}
      ${error && html`<p class="error-box">${error}</p>`}
    </div>`;
  }
  const refs = d.references ?? [];
  const options = (library ?? []).filter(a => a.reference && a.id !== asset.id);
  if (!refs.length && !options.length) return null;
  const add = spec => spec && !refs.some(r => r.spec === spec) && patch({ references: [...refs.map(r => r.spec), spec] });
  return html`<div class="card stack" style="margin-bottom:12px">
    <div class="row" style="justify-content:space-between">
      <h2 style="margin:0">Drawn from</h2>
      <span class="muted">Claude sends these with every generation of ${asset.id} that names no references of its own.</span>
    </div>
    ${refs.length > 0 &&
    html`<div class="row">
      ${refs.map(
        r => html`<figure class="ref">
          <div class="row" style="gap:2px">${r.images.slice(0, 4).map(im => html`<img class="checker" style="max-width:${r.images.length > 1 ? 60 : 120}px" src=${im.url} alt=${im.label} />`)}</div>
          <figcaption class="muted">
            <a href=${`#/asset/${r.spec.slice(4).split('/')[0]}`}>${r.spec}</a>${r.images.length > 1 ? ` (${r.images.length} images)` : ''}
            ${r.error && html`<span class="warn-text">${r.error}</span>`}
            <button class="link" disabled=${busy} onClick=${() => patch({ references: refs.filter(x => x.spec !== r.spec).map(x => x.spec) })}>remove</button>
          </figcaption>
        </figure>`
      )}
    </div>`}
    ${options.length > 0 &&
    html`<label class="row" style="gap:6px">add
      <select value="" disabled=${busy} onChange=${e => add(e.target.value)}>
        <option value="">a reference…</option>
        ${options.map(
          a => html`<optgroup label=${a.id}>
            <option value=${`ref:${a.id}`}>${a.id}${(a.labels?.length ?? 0) > 1 ? `: all ${a.labels.length} images` : ''}</option>
            ${(a.labels?.length ?? 0) > 1 && a.labels.map(l => html`<option value=${`ref:${a.id}/${l}`}>${a.id}/${l}</option>`)}
          </optgroup>`
        )}
      </select>
    </label>`}
    ${error && html`<p class="error-box">${error}</p>`}
  </div>`;
}
