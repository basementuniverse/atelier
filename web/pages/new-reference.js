import { useState } from 'preact/hooks';
import { html, api, useApi, readDataUrl } from '../components/core.js';

/** #/new-reference: images uploaded as a reference asset (free), optionally cut into the figures on a sheet */
export function NewReference() {
  const assets = useApi('assets');
  const [f, setF] = useState({ id: '', description: '', split: false });
  const [files, setFiles] = useState([]); // { name, data }
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState();
  const set = (k, v) => setF(prev => ({ ...prev, [k]: v }));
  const taken = (assets.data ?? []).some(a => a.id === f.id);
  const idOk = /^[a-z0-9][a-z0-9-_]*$/.test(f.id) && !taken;
  const addFiles = async e => {
    const picked = [...e.target.files];
    e.target.value = '';
    const read = await Promise.all(picked.map(async file => ({ name: file.name, data: await readDataUrl(file) })));
    setFiles(list => [...list, ...read]);
    if (!f.id && picked[0]) set('id', picked[0].name.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''));
  };
  const submit = async () => {
    setSaving(true);
    setError(undefined);
    try {
      const r = await api('references', { method: 'POST', body: { id: f.id, description: f.description.trim(), images: files, split: f.split } });
      location.hash = `#/asset/${r.assetId}`;
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  return html`
    <div class="row" style="margin-bottom:8px">
      <a class="back" href="#/production" title="Back to production" aria-label="Back to production">‹</a>
      <h1 style="margin:0">New reference</h1>
    </div>
    <p class="muted" style="margin-top:0">An image to work from: a mockup, concept art, a character sheet. Free. On its page you can box or mask parts of it to cut them out, and queue variations, a turnaround or poses for Claude.</p>
    <div class="card stack" style="max-width:720px">
      <div class="row">
        <label class="row" style="gap:6px">id <input type="text" value=${f.id} placeholder="knight-concept" onInput=${e => set('id', e.target.value.trim().toLowerCase())} /></label>
        ${f.id && !idOk && html`<span class="warn-text">${taken ? 'taken' : 'lowercase letters, digits, - and _'}</span>`}
      </div>
      <label class="stack" style="gap:4px">what it shows
        <textarea rows="2" value=${f.description} placeholder="A knight in dented blue plate armour with a red plume" onInput=${e => set('description', e.target.value)} />
      </label>
      <label class="row" style="gap:6px">images <input type="file" accept="image/png,image/jpeg,image/webp" multiple onChange=${addFiles} /></label>
      <div class="row">
        ${files.map(
          (x, i) => html`<figure class="ref">
            <img class="checker" src=${x.data} alt=${x.name} />
            <figcaption class="muted">${x.name} <a href="javascript:void 0" onClick=${() => setFiles(list => list.filter((_, j) => j !== i))}>remove</a></figcaption>
          </figure>`
        )}
      </div>
      <label class="row" style="gap:6px"><input type="checkbox" checked=${f.split} onChange=${e => set('split', e.target.checked)} /> It's a sheet: cut it into the separate figures on it (they need empty space or a flat background between them)</label>
      <div class="row">
        <button class="primary" disabled=${saving || !idOk || !f.description.trim() || !files.length} onClick=${submit}>Create reference</button>
      </div>
      ${error && html`<p class="error-box">${error}</p>`}
    </div>
  `;
}
