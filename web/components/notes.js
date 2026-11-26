// Standing direction notes (Phase 16): what always holds for the game, a kind of asset, or one asset.
// buildPrompt adds them to every prompt; Claude sees them with each task.
import { useState } from 'preact/hooks';
import { html, api, useApi } from './core.js';

const KINDS = ['character', 'object', 'prop', 'tile', 'effect', 'ui', 'scene', 'tileset', 'kit'];

function NoteRow({ n, assetId, editable, onChange }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(n.text);
  const [error, setError] = useState();
  const call = async (method, body) => {
    setError(undefined);
    try {
      await api(`notes/${n.id}`, { method, body: { ...(assetId ? { assetId } : {}), ...body } });
      setEditing(false);
      onChange();
    } catch (e) {
      setError(e.message);
    }
  };
  return html`<li class="note">
    ${editing
      ? html`<span class="row" style="flex:1"><input style="flex:1" value=${text} onInput=${e => setText(e.target.value)} /><button class="primary" onClick=${() => call('PATCH', { text })} disabled=${!text.trim()}>Save</button><button onClick=${() => (setEditing(false), setText(n.text))}>Cancel</button></span>`
      : html`<span style="flex:1">${n.text}
          ${n.kinds?.length ? html` <span class="muted">(${n.kinds.join(', ')} only)</span>` : ''}
          ${!editable ? html` <span class="muted">· the style guide's</span>` : ''}
          ${n.task ? html` <a class="muted" href=${`#/task/${n.task}`}>· from a task</a>` : ''}
          ${n.by === 'claude' ? html` <span class="muted">· pinned by Claude</span>` : ''}</span>`}
    ${editable &&
    !editing &&
    html`<span class="row actions">
      <label class="row muted" title="In providers' prompts; off: Claude sees it, providers don't"><input type="checkbox" checked=${n.prompt} onChange=${e => call('PATCH', { prompt: e.target.checked })} /> in prompts</label>
      <button class="link" onClick=${() => setEditing(true)}>Edit</button>
      <button class="link" onClick=${() => confirm(`Remove "${n.text}"?`) && call('DELETE', {})}>Remove</button>
    </span>`}
    ${error && html`<span class="error-box">${error}</span>`}
  </li>`;
}

/** The notes for an asset (its own, editable, and the style guide's that apply), or the style guide's */
export function NotesCard({ assetId }) {
  const notes = useApi(assetId ? `notes?assetId=${encodeURIComponent(assetId)}` : 'notes');
  const [text, setText] = useState('');
  const [inPrompts, setInPrompts] = useState(true);
  const [kinds, setKinds] = useState([]);
  const [error, setError] = useState();
  const d = notes.data;
  const add = async () => {
    setError(undefined);
    try {
      await api('notes', { method: 'POST', body: { ...(assetId ? { assetId } : {}), text: text.trim(), prompt: inPrompts, ...(!assetId && kinds.length ? { kinds } : {}) } });
      setText('');
      setKinds([]);
      notes.reload();
    } catch (e) {
      setError(e.message);
    }
  };
  const own = d ? (assetId ? d.asset : d.style) : [];
  const inherited = d && assetId ? d.applying.filter(n => !d.asset.some(m => m.id === n.id)) : [];
  return html`<div class="card stack">
    <h2 style="margin:0">Standing notes</h2>
    <p class="muted" style="margin:0">
      ${assetId
        ? "What always holds for this asset (\"the staff is always in his right hand\"): added to every prompt for it, and shown to Claude with each task."
        : 'What always holds for the whole game, or for one kind of asset: added to every prompt, and shown to Claude with each task.'}
    </p>
    ${notes.error && html`<span class="error-box">${notes.error}</span>`}
    ${d &&
    html`<ul class="notes">
      ${own.map(n => html`<${NoteRow} key=${n.id} n=${n} assetId=${assetId} editable=${true} onChange=${notes.reload} />`)}
      ${inherited.map(n => html`<${NoteRow} key=${n.id} n=${n} editable=${false} onChange=${notes.reload} />`)}
      ${!own.length && !inherited.length && html`<li class="muted">None yet.</li>`}
    </ul>`}
    <div class="row">
      <input style="flex:1" placeholder=${assetId ? 'e.g. the staff is always in his right hand' : 'e.g. outlines are dark brown, never black'} value=${text} maxlength="500" onInput=${e => setText(e.target.value)} onKeyDown=${e => e.key === 'Enter' && text.trim() && add()} />
      <button class="primary" disabled=${!text.trim()} onClick=${add}>Add</button>
    </div>
    <div class="row muted">
      <label class="row"><input type="checkbox" checked=${inPrompts} onChange=${e => setInPrompts(e.target.checked)} /> in prompts</label>
      ${!assetId &&
      html`<span>for</span>${KINDS.map(k => html`<label class="row"><input type="checkbox" checked=${kinds.includes(k)} onChange=${e => setKinds(e.target.checked ? [...kinds, k] : kinds.filter(x => x !== k))} />${k}</label>`)}
        <span>(none ticked: every asset)</span>`}
    </div>
    ${error && html`<span class="error-box">${error}</span>`}
  </div>`;
}

/**
 * After a task is accepted (Phase 16): keep its fix as a standing note, so it
 * holds next time. Pre-filled from your instructions; Claude's summary is the other choice.
 */
export function LessonCard({ task }) {
  const key = `atelier.lesson.${task.id}`;
  const notes = useApi(task.assetId ? `notes?assetId=${encodeURIComponent(task.assetId)}` : 'notes');
  const first = s => (s ?? '').trim().split(/\n\s*\n/)[0].replace(/\s+/g, ' ').slice(0, 300);
  const [text, setText] = useState(() => first(task.instructions || task.title));
  const [where, setWhere] = useState(task.assetId ? 'asset' : 'style');
  const [hidden, setHidden] = useState(() => localStorage.getItem(key) === '1');
  const [saved, setSaved] = useState();
  const [error, setError] = useState();
  const d = notes.data;
  if (hidden || !d) return null;
  const kept = [...(d.asset ?? []), ...d.style].find(n => n.task === task.id);
  if (kept || saved) return html`<div class="card"><span class="muted">Kept as a standing note: “${(saved ?? kept).text}”.</span></div>`;
  const summary = first(task.result?.summary);
  const save = async () => {
    setError(undefined);
    try {
      setSaved(await api('notes', { method: 'POST', body: { ...(where === 'asset' ? { assetId: task.assetId } : {}), text: text.trim(), task: task.id } }));
    } catch (e) {
      setError(e.message);
    }
  };
  return html`<div class="card stack lesson">
    <h2 style="margin:0">Keep this as a standing note?</h2>
    <p class="muted" style="margin:0">So the fix holds next time: it goes into every prompt ${where === 'asset' ? `for ${task.assetId}` : 'for the game'}, and Claude sees it with each task.</p>
    <textarea rows="2" maxlength="500" value=${text} onInput=${e => setText(e.target.value)}></textarea>
    ${summary && html`<div class="muted">Claude’s summary: “${summary}” <button class="link" onClick=${() => setText(summary)}>use these words</button></div>`}
    <div class="row">
      ${task.assetId &&
      html`<select value=${where} onChange=${e => setWhere(e.target.value)}>
        <option value="asset">on ${task.assetId}</option>
        <option value="style">on the style guide (every asset)</option>
      </select>`}
      <button class="primary" disabled=${!text.trim()} onClick=${save}>Keep it</button>
      <button onClick=${() => (localStorage.setItem(key, '1'), setHidden(true))}>No thanks</button>
    </div>
    ${error && html`<span class="error-box">${error}</span>`}
  </div>`;
}
