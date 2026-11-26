import { useState } from 'preact/hooks';
import { html, api, useApi, hashQuery, readDataUrl } from '../components/core.js';
import { TASK_MODES, BriefAnimations } from '../components/tasks.js';
import { SaveTemplate, TemplatePicker } from '../components/templates.js';

/** The asset viewer; with ?task=<id> its markup tools work on that task (from the Task page) */
export const COMMON_CANVASES = { pixel: [16, 24, 32, 48, 64, 96, 128], other: [64, 96, 128, 192, 256, 384] };

/**
 * #/new-asset: the brief. The asset record is created at once (free) with the canvas, directions and
 * mirroring; drawing it, and the animations wanted, become a brief task in the queue.
 */
export function NewAsset() {
  const opts = useApi('briefs');
  const [f, setF] = useState({ id: '', kind: 'character', description: '', width: '', height: '', directions: '4', mirror: '', instructions: '', mode: '', maxUsd: '' });
  const [animations, setAnimations] = useState([]);
  const [refs, setRefs] = useState([]); // { name, data, style }
  const [library, setLibrary] = useState(() => (hashQuery().ref ? [hashQuery().ref] : [])); // ref: specs
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState();
  const o = opts.data;
  const set = (k, v) => setF(prev => ({ ...prev, [k]: v }));
  const sizes = o ? COMMON_CANVASES[o.render === 'pixel' ? 'pixel' : 'other'] : [];
  const taken = o?.ids.includes(f.id);
  const idOk = /^[a-z0-9][a-z0-9-_]*$/.test(f.id) && !taken;
  const ready = idOk && f.description.trim() && Number(f.width) > 0 && Number(f.height) > 0;
  const addFiles = async e => {
    const files = [...e.target.files];
    e.target.value = '';
    const read = await Promise.all(files.map(async file => ({ name: file.name, data: await readDataUrl(file), style: false })));
    setRefs(r => [...r, ...read]);
  };
  const submit = async status => {
    setSaving(true);
    setError(undefined);
    try {
      const t = await api('briefs', {
        method: 'POST',
        body: {
          asset: {
            id: f.id,
            kind: f.kind,
            description: f.description.trim(),
            canvas: { width: Number(f.width), height: Number(f.height) },
            directions: f.directions,
            ...(f.mirror ? { mirror: f.mirror } : {}),
            ...(library.length ? { references: library } : {}),
          },
          instructions: f.instructions,
          animations: animations.filter(a => a.name),
          policy: { ...(f.mode ? { mode: f.mode } : {}), ...(f.maxUsd !== '' ? { maxUsd: Number(f.maxUsd) } : {}) },
          status,
          references: refs,
        },
      });
      location.hash = `#/task/${t.id}`;
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  if (opts.error) return html`<p class="error-box">${opts.error}</p>`;
  if (!o) return html`<p class="muted">Loading…</p>`;
  return html`
    <div class="row" style="margin-bottom:8px">
      <a class="back" href="#/production" title="Back to production" aria-label="Back to production">‹</a>
      <h1 style="margin:0">New asset</h1>
    </div>
    <p class="muted" style="margin-top:0">The asset is created now, for free. Drawing it is queued as a task for Claude, with your references and the animations you want.</p>
    <div class="task-layout">
      <div class="card stack task-form">
        <div class="row">
          <label class="row" style="gap:6px">id <input type="text" value=${f.id} placeholder="goblin-archer" onInput=${e => set('id', e.target.value.trim().toLowerCase())} /></label>
          ${f.id && !idOk && html`<span class="warn-text">${taken ? 'taken' : 'lowercase letters, digits, - and _'}</span>`}
          <label class="row" style="gap:6px">kind
            <select value=${f.kind} onChange=${e => set('kind', e.target.value)}>
              ${['character', 'prop', 'object', 'effect', 'ui', 'tile', 'scene'].map(k => html`<option value=${k}>${k}</option>`)}
            </select>
          </label>
        </div>
        <label class="stack" style="gap:4px">what it looks like
          <textarea rows="3" value=${f.description} placeholder="A small goblin archer in a patched green hood, short bow, quiver on the back" onInput=${e => set('description', e.target.value)} />
        </label>
        <fieldset class="stack">
          <legend>Canvas</legend>
          <div class="row">
            <input type="number" min="1" style="width:72px" value=${f.width} placeholder="width" aria-label="Canvas width" onInput=${e => set('width', e.target.value)} />×
            <input type="number" min="1" style="width:72px" value=${f.height} placeholder="height" aria-label="Canvas height" onInput=${e => set('height', e.target.value)} />
            <span class="muted">px, in final pixels</span>
          </div>
          <div class="row">
            ${o.canvases.map(c => html`<button title=${`Used by ${c.used.join(', ')}`} onClick=${() => (set('width', String(c.width)), set('height', String(c.height)))}>${c.width}×${c.height} <span class="muted">like ${c.used[0]}${c.used.length > 1 ? ` +${c.used.length - 1}` : ''}</span></button>`)}
            ${sizes.filter(n => !o.canvases.some(c => c.width === n && c.height === n)).map(n => html`<button onClick=${() => (set('width', String(n)), set('height', String(n)))}>${n}×${n}</button>`)}
          </div>
          ${o.render !== 'pixel' && Number(f.width) && Math.max(Number(f.width), Number(f.height)) < 96 ? html`<p class="warn-text" style="margin:0">${o.render} art is drawn at about 1024 px and shrunk to the canvas: 128 or more keeps the detail.</p>` : ''}
        </fieldset>
        <div class="row">
          <label class="row" style="gap:6px">directions
            <select value=${f.directions} onChange=${e => set('directions', e.target.value)}>
              ${Object.entries(o.directions).map(([k, list]) => html`<option value=${k}>${k}: ${list.join(' ')}</option>`)}
            </select>
          </label>
          <label class="row" style="gap:6px">east-facing
            <select value=${f.mirror} onChange=${e => set('mirror', e.target.value)}>
              <option value="">project default (${o.mirror === 'flip' || o.mirror === true ? 'flip' : 'generate'})</option>
              <option value="flip">flip the west-facing ones (free; swaps one-handed items)</option>
              <option value="generate">draw them too</option>
            </select>
          </label>
        </div>
        <fieldset class="stack">
          <legend>Animations wanted</legend>
          <${TemplatePicker}
            filter=${t => t.animations.length > 0 || t.kind === 'brief'}
            onPick=${t => {
              if (t.animations.length) setAnimations(t.animations);
              if (t.instructions) set('instructions', [t.instructions, f.instructions].map(s => s?.trim()).filter(Boolean).join('\n\n'));
              if (t.policy?.mode) set('mode', t.policy.mode);
              if (t.policy?.maxUsd !== undefined) set('maxUsd', t.policy.maxUsd);
            }}
          />
          <${BriefAnimations} value=${animations} motions=${o.motions} onChange=${setAnimations} />
          <${SaveTemplate} label="Save these as a template" body=${() => ({ kind: 'brief', instructions: f.instructions, animations: animations.filter(a => a.name), ...(f.mode || f.maxUsd !== '' ? { policy: { ...(f.mode ? { mode: f.mode } : {}), ...(f.maxUsd !== '' ? { maxUsd: Number(f.maxUsd) } : {}) } } : {}) })} />
          <p class="muted" style="margin:0">Besides a still in each direction. Pick a skeleton motion to have it drawn from the skeleton, or describe the beats.</p>
        </fieldset>
        <label class="stack" style="gap:4px">anything else
          <textarea rows="3" value=${f.instructions} placeholder="Notes for Claude: what matters about the design, what to avoid" onInput=${e => set('instructions', e.target.value)} />
        </label>
        <div class="row">
          <label class="row" style="gap:6px">Claude may
            <select value=${f.mode} onChange=${e => set('mode', e.target.value)}>
              <option value="">use the project default</option>
              ${Object.entries(TASK_MODES).map(([k, label]) => html`<option value=${k}>${k}: ${label}</option>`)}
            </select>
          </label>
          <label class="row" style="gap:4px">spend at most $<input type="number" min="0" step="0.1" style="width:80px" value=${f.maxUsd} placeholder="no cap" onInput=${e => set('maxUsd', e.target.value)} aria-label="Task cap in USD" /></label>
        </div>
        <div class="row">
          <button class="primary" disabled=${saving || !ready} onClick=${() => submit('queued')}>Create and queue</button>
          <button disabled=${saving || !ready} onClick=${() => submit('draft')}>Create, task as draft</button>
        </div>
        ${error && html`<p class="error-box">${error}</p>`}
      </div>
      <div class="card stack">
        <h2>References</h2>
        ${o.references.length > 0 &&
        html`<div class="stack">
          <p class="muted" style="margin:0">Draw it from a reference you have: pick all of one, or single images. They stay on the asset, so every later generation of it uses them too.</p>
          ${o.references.map(r => {
            const all = `ref:${r.id}`;
            const on = spec => library.includes(spec);
            const flip = spec => setLibrary(list => (list.includes(spec) ? list.filter(x => x !== spec) : [...list.filter(x => spec !== all || !x.startsWith(`${all}/`)), spec]));
            return html`<div class="stack lib-ref" style="gap:4px">
              <label class="row" style="gap:6px"><input type="checkbox" checked=${on(all)} onChange=${() => flip(all)} /><strong>${r.id}</strong> <span class="muted clip" title=${r.description}>${r.description}</span></label>
              <div class="row" style="gap:4px">
                ${r.images.map(im => {
                  const spec = `${all}/${im.label}`;
                  const picked = on(all) || on(spec);
                  return html`<button class=${`lib-image${picked ? ' on' : ''}`} disabled=${on(all)} title=${spec} onClick=${() => flip(spec)}><img class="checker" src=${im.url} alt=${im.label} /><span class="muted">${im.label}</span></button>`;
                })}
              </div>
            </div>`;
          })}
        </div>`}
        <p class="muted" style="margin:0">Or add images: a concept, a sketch, an earlier design. Tick "style" for images of the look rather than the subject: those go to art/style/refs/.</p>
        <label class="row" style="gap:6px">add <input type="file" accept="image/png,image/jpeg,image/webp" multiple onChange=${addFiles} /></label>
        <div class="row">
          ${refs.map(
            (r, i) => html`<figure class="ref">
              <img class="checker" src=${r.data} alt=${r.name} />
              <figcaption class="muted">
                ${r.name}
                <label class="row" style="gap:3px"><input type="checkbox" checked=${r.style} onChange=${e => setRefs(list => list.map((x, j) => (j === i ? { ...x, style: e.target.checked } : x)))} /> style</label>
                <a href="javascript:void 0" onClick=${() => setRefs(list => list.filter((_, j) => j !== i))}>remove</a>
              </figcaption>
            </figure>`
          )}
        </div>
      </div>
    </div>
  `;
}
