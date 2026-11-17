// The object picker (extract_objects { dryRun } in a widget): tick the objects
// to keep, name them, and cut them out (free).
import { useState } from 'preact/hooks';
import { html } from './common.js';

const slug = s =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** objects: [{ label, thumb, size, area }]; onExtract({ only, names }) resolves or throws */
export function ObjectPicker({ objects, into, onExtract, disabled, pixel }) {
  const [keep, setKeep] = useState(objects.map((_, i) => i + 1));
  const [names, setNames] = useState(objects.map(() => ''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState();
  const toggle = n => setKeep(k => (k.includes(n) ? k.filter(x => x !== n) : [...k, n].sort((a, b) => a - b)));
  const extract = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const chosen = keep.map(n => slug(names[n - 1]));
      await onExtract({ only: keep, names: chosen.every(Boolean) ? chosen : undefined });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const named = keep.filter(n => slug(names[n - 1])).length;
  return html`<div class="stack">
    <div class="gallery objects">
      ${objects.map(
        (o, i) => html`<div class=${`cand${keep.includes(i + 1) ? ' sel' : ''}`}>
          <label class="row" style="gap:6px;justify-content:center"><input type="checkbox" disabled=${disabled} checked=${keep.includes(i + 1)} onChange=${() => toggle(i + 1)} /> ${i + 1}</label>
          <img class=${`checker${pixel ? ' pix' : ''}`} src=${o.thumb} alt=${o.label} />
          <div class="muted" style="font-size:12px">${o.label} · ${o.size}</div>
          <input type="text" aria-label=${`Name for object ${i + 1}`} placeholder="name (optional)" disabled=${disabled || !keep.includes(i + 1)} value=${names[i]} onInput=${e => setNames(ns => ns.map((v, j) => (j === i ? e.target.value : v)))} />
        </div>`
      )}
    </div>
    <div class="row">
      <button type="button" class="primary" disabled=${disabled || busy || !keep.length} onClick=${extract}>Cut out ${keep.length} as ${into === 'references' ? 'references' : into === 'candidates' ? 'candidates' : 'props'}</button>
      ${named > 0 && named < keep.length && html`<span class="warn-text">Name all the ticked objects, or none (they're numbered then).</span>`}
    </div>
    ${error && html`<p class="error-box">${error}</p>`}
  </div>`;
}
