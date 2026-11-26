// Task templates (Phase 16): instructions you reuse, a brief's animations, a recipe's inputs, in
// art/templates/. Picked in New task, New asset and a recipe's form; saved from a task's form.
import { useState } from 'preact/hooks';
import { html, api, useApi } from './core.js';

/** A select of templates (those `filter` keeps); picking one hands it to onPick */
export function TemplatePicker({ filter = () => true, onPick, label = 'From a template' }) {
  const templates = useApi('templates');
  const [picked, setPicked] = useState('');
  const list = (templates.data ?? []).filter(filter);
  if (!list.length) return null;
  return html`<label class="row template-picker">${label}
    <select
      value=${picked}
      onChange=${e => {
        setPicked(e.target.value);
        const t = list.find(x => x.id === e.target.value);
        if (t) onPick(t);
      }}
    >
      <option value="">—</option>
      ${list.map(t => html`<option value=${t.id} title=${t.description ?? ''}>${t.title}</option>`)}
    </select>
  </label>`;
}

/** Save what a form holds as a template: a name, then the form's own fields (`body()`) */
export function SaveTemplate({ body, label = 'Save as template' }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState();
  const [error, setError] = useState();
  const id = title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const save = async () => {
    setError(undefined);
    try {
      const t = await api('templates', { method: 'POST', body: { ...body(), id, title: title.trim() } });
      setMessage(`Saved “${t.title}”: pick it in New task, New asset or a recipe's form.`);
      setOpen(false);
      setTitle('');
    } catch (e) {
      setError(e.message);
    }
  };
  if (!open) return html`<span class="row"><button title="Keep these instructions to reuse (art/templates/)" onClick=${() => (setOpen(true), setMessage(undefined))}>${label}</button>${message && html`<span class="muted">${message}</span>`}</span>`;
  return html`<span class="row">
    <input placeholder="the template's name, e.g. Our walk" value=${title} onInput=${e => setTitle(e.target.value)} onKeyDown=${e => e.key === 'Enter' && id && save()} />
    <button class="primary" disabled=${!id} onClick=${save}>Save</button>
    <button onClick=${() => setOpen(false)}>Cancel</button>
    ${error && html`<span class="error-box">${error}</span>`}
  </span>`;
}
