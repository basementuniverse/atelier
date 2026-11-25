import { useEffect, useState } from 'preact/hooks';
import { html, api, useApi } from '../components/core.js';
import { ImageModal } from '../components/viewer.js';

export const ENFORCE = {
  off: 'Off: use it only where asked',
  warn: 'Warn about colours off the palette',
  quantise: 'Snap every normalised frame to it',
};

export function StyleGuide({ embedded }) {
  const style = useApi('style');
  const [draft, setDraft] = useState();
  const [message, setMessage] = useState();
  const [error, setError] = useState();
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState(); // { url, file }: a reference open in the modal
  const s = style.data;

  const fromGuide = g => ({ promptPrefix: g.promptPrefix, negative: g.negative.join('\n'), notes: g.notes });
  useEffect(() => {
    if (s && !draft) setDraft(fromGuide(s.guide));
  }, [s]);

  const save = async patch => {
    setBusy(true);
    setError(undefined);
    setMessage(undefined);
    try {
      await api('style', { method: 'PATCH', body: patch });
      await style.reload();
      setMessage('Saved. New generations use it; assets made before keep their look.');
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (style.error) return html`<p class="error-box">${style.error}</p>`;
  if (!s || !draft) return html`<p class="muted">Loading…</p>`;

  const g = s.guide;
  const negative = draft.negative.split('\n').map(l => l.trim()).filter(Boolean);
  const dirty = draft.promptPrefix !== g.promptPrefix || draft.notes !== g.notes || negative.join('\n') !== g.negative.join('\n');
  const references = g.references;
  const setReferences = list => save({ references: list });
  const thumb = r => html`<button class="ref-open" title="View larger" onClick=${() => setViewing(r)}>
    <img class=${`checker${g.render === 'pixel' ? ' pix' : ''}`} src=${r.url} alt=${r.file} />
  </button>`;

  return html`
    ${viewing && html`<${ImageModal} src=${viewing.url} title=${viewing.file} pixel=${g.render === 'pixel'} onClose=${() => setViewing(undefined)} />`}
    ${!embedded && html`<h1>Style guide</h1>`}
    <p class="muted" style="margin-top:0">${g.name}: ${g.render}, ${g.projection}. Provider settings are edited through Claude with style_guide_update.</p>
    <div class="editor">
      <div class="stack">
        <div class="card stack">
          <h2 style="margin:0">Prompt</h2>
          <label>Prompt prefix: the style of every image
            <textarea value=${draft.promptPrefix} onInput=${e => setDraft({ ...draft, promptPrefix: e.target.value })} placeholder="e.g. 16-bit fantasy, muted earth tones, soft top-left light" />
          </label>
          <label>Avoid: one thing per line
            <textarea value=${draft.negative} onInput=${e => setDraft({ ...draft, negative: e.target.value })} placeholder="text\nwatermark" />
          </label>
          <label>Notes: for you and Claude, not sent to providers
            <textarea value=${draft.notes} onInput=${e => setDraft({ ...draft, notes: e.target.value })} />
          </label>
          <div class="row">
            <button class="primary" disabled=${!dirty || busy} onClick=${() => save({ promptPrefix: draft.promptPrefix, negative, notes: draft.notes })}>Save</button>
            <button disabled=${!dirty || busy} onClick=${() => setDraft(fromGuide(g))}>Discard</button>
          </div>
          <div>
            <div class="muted" style="margin-bottom:4px">As saved, a prompt reads:</div>
            <div class="prompt-preview">${s.prompt}</div>
          </div>
          ${message && html`<div class="muted">${message}</div>`}
          ${error && html`<div class="error-box">${error}</div>`}
        </div>
        <div class="card stack">
          <h2 style="margin:0">References</h2>
          <p class="muted" style="margin:0">Providers match these images' look, not their content. PixelLab and Ludo use the first one; OpenAI gets them all.</p>
          ${!references.length && html`<p class="muted" style="margin:0">None yet.</p>`}
          <div class="refs">
            ${s.references.map(
              (r, i) => html`<div class="ref">
                ${r.url ? thumb(r) : html`<div class="missing checker">missing</div>`}
                <div class="name">${r.file}</div>
                <div class="row" style="gap:6px">
                  ${i > 0 && html`<button disabled=${busy} onClick=${() => setReferences([r.file, ...references.filter(f => f !== r.file)])}>Make first</button>`}
                  <button class="danger" disabled=${busy} onClick=${() => setReferences(references.filter(f => f !== r.file))}>Remove</button>
                </div>
              </div>`
            )}
          </div>
          ${s.available.length > 0 &&
          html`<div class="stack">
            <h2 style="margin:0">In art/style/</h2>
            <div class="refs">
              ${s.available.map(
                r => html`<div class="ref">
                  ${thumb(r)}
                  <div class="name">${r.file}</div>
                  <div><button disabled=${busy} onClick=${() => setReferences([...references, r.file])}>Add</button></div>
                </div>`
              )}
            </div>
          </div>`}
        </div>
      </div>
      <div class="stack">
        <div class="card stack">
          <h2 style="margin:0">Palette</h2>
          ${s.palette.file && !s.palette.found && html`<p class="error-box" style="margin:0">art/style/${s.palette.file} is missing.</p>`}
          ${!s.palette.file && html`<p class="muted" style="margin:0">No palette yet. Ask Claude to derive a style guide from a reference image, or to run palette_extract.</p>`}
          ${s.palette.colours.length > 0 &&
          html`<div class="muted">${s.palette.colours.length} colours in ${s.palette.file}</div>
            <div class="swatches">${s.palette.colours.map(c => html`<div class="swatch" style=${`background:${c}`} title=${c}></div>`)}</div>`}
          <label>While normalising
            <select disabled=${busy || !s.palette.found} value=${g.palette.enforce} onChange=${e => save({ palette: { enforce: e.target.value } })}>
              ${Object.entries(ENFORCE).map(([k, v]) => html`<option value=${k}>${v}</option>`)}
            </select>
          </label>
        </div>
        <div class="card">
          <h2>Look</h2>
          <dl class="kv">
            <dt>Render</dt><dd>${g.render}</dd>
            <dt>Projection</dt><dd>${g.projection}</dd>
            <dt>Light</dt><dd>${g.light.direction}</dd>
            <dt>Working scale</dt><dd>${g.resolution.workingScale}×</dd>
            <dt>Downscale</dt><dd>${g.resolution.downscaleKernel}</dd>
          </dl>
        </div>
      </div>
    </div>
  `;
}

// Task queue (Phase 5): work you write for Claude to do in a later conversation
