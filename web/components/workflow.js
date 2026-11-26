// The workflow spine in the web app (Phase 12): an asset's stages, next steps with what does them,
// recipes as buttons with their estimates, recipe runs, and browser notifications.
import { useEffect, useRef, useState } from 'preact/hooks';
import { html, api, useApi, fmtTime } from './core.js';
import { copyText } from './tasks.js';
import { SaveTemplate, TemplatePicker } from './templates.js';

/** concept → still → … → exported, each done or not */
export function StageStrip({ stages, next }) {
  if (!stages?.length) return null;
  return html`<ol class="stage-strip" aria-label="Stages">
    ${stages.map(s => html`<li class=${s.done ? 'done' : next?.id === s.id ? 'next' : ''} title=${next?.id === s.id ? `Needs ${next.needs}` : s.done ? 'Done' : ''}>${s.label}</li>`)}
  </ol>`;
}

/** What a recipe needs beyond what it was given: the JSON schema's properties without a value yet */
function extraFields(recipe, args) {
  const props = recipe.inputs?.properties ?? {};
  return Object.entries(props).filter(([k]) => args[k] === undefined && !(k in (recipe.defaults ?? {})));
}

/** A small form for a recipe's other inputs, from its JSON schema */
function RecipeForm({ recipe, args, onRun, onCancel, busy }) {
  const [values, setValues] = useState({});
  const [note, setNote] = useState('');
  // a template (Phase 16) holding this recipe's inputs: its arguments fill in what's left empty
  const [template, setTemplate] = useState();
  const required = recipe.inputs?.required ?? [];
  const fields = extraFields(recipe, args);
  const set = (k, v) => setValues(x => ({ ...x, [k]: v }));
  const field = ([k, p]) => {
    const label = html`<span title=${p.description ?? ''}>${k}${required.includes(k) ? ' *' : ''}</span>`;
    if (p.enum) {
      return html`<label class="row">${label}<select value=${values[k] ?? ''} onChange=${e => set(k, e.target.value || undefined)}>
        <option value="">${p.default !== undefined ? `default (${p.default})` : '—'}</option>${p.enum.map(o => html`<option value=${o}>${o}</option>`)}
      </select></label>`;
    }
    if (p.type === 'boolean') return html`<label class="row"><input type="checkbox" checked=${!!values[k]} onChange=${e => set(k, e.target.checked)} />${label}</label>`;
    const type = p.type === 'number' || p.type === 'integer' ? 'number' : 'text';
    return html`<label class="row">${label}<input type=${type} placeholder=${p.default !== undefined ? String(p.default) : (p.description ?? '')} value=${values[k] ?? ''} onInput=${e => set(k, e.target.value === '' ? undefined : type === 'number' ? Number(e.target.value) : e.target.value)} /></label>`;
  };
  return html`<div class="recipe-form stack">
    <strong>${recipe.title}</strong>
    <span class="muted">${recipe.description}</span>
    <${TemplatePicker} filter=${t => t.recipe?.id === recipe.id} onPick=${t => setTemplate(t)} label="Inputs from a template" />
    ${template && html`<span class="muted">${Object.entries(template.recipe.args).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' · ') || 'no inputs'} (what you type below wins)</span>`}
    ${fields.map(field)}
    ${recipe.judgement !== false && html`<label class="stack"><span class="muted">Anything else for Claude (optional)</span><textarea value=${note} onInput=${e => setNote(e.target.value)} /></label>`}
    <div class="row">
      <button class="primary" disabled=${busy} onClick=${() => onRun({ ...args, ...values }, note || undefined, template?.id)}>${recipe.judgement === false ? 'Run' : 'Queue it'}</button>
      <button onClick=${onCancel}>Cancel</button>
      <${SaveTemplate} label="Save inputs as a template" body=${() => ({ kind: 'recipe', recipe: { id: recipe.id, args: Object.fromEntries(Object.entries({ ...(template?.recipe.args ?? {}), ...values }).filter(([k, v]) => v !== undefined && k !== 'assetId')) }, ...(note ? { instructions: note } : {}) })} />
    </div>
  </div>`;
}

/**
 * One recipe as a button with its estimate. Free ones run at once; paid ones without
 * judgement run on the server (Work → Runs); the rest become a task in the queue.
 */
export function RecipeButton({ recipe, args = {}, label, onDone, primary }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState();
  const [error, setError] = useState();
  const fields = extraFields(recipe, { ...recipe.defaults, ...args });
  const required = (recipe.inputs?.required ?? []).filter(k => args[k] === undefined && recipe.defaults?.[k] === undefined);
  const est = recipe.estimate?.text ?? '';
  const how = recipe.judgement === false ? (recipe.paid ? 'runs on the server' : 'runs now') : 'queued for Claude';
  const run = async (a, note, template) => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api(`recipes/${recipe.id}`, { method: 'POST', body: { args: a, note, ...(template ? { template } : {}) } });
      setResult(r);
      setOpen(false);
      onDone?.(r);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const click = () => (fields.length && (required.length || recipe.judgement !== false) ? setOpen(o => !o) : run({ ...recipe.defaults, ...args }));
  return html`<span class="recipe">
    <button class=${primary ? 'primary' : ''} disabled=${busy} title=${`${recipe.description}\n${est ? `${est}, ` : ''}${how}`} onClick=${click}>
      ${label ?? recipe.title}${est ? html` <span class="est">${est}</span>` : ''}
    </button>
    ${open && html`<${RecipeForm} recipe=${recipe} args=${{ ...recipe.defaults, ...args }} busy=${busy} onRun=${run} onCancel=${() => setOpen(false)} />`}
    ${error && html`<span class="error-box">${error}</span>`}
    ${result?.kind === 'task' && html`<span class="muted">Queued: <a href=${`#/task/${result.task.id}`}>${result.task.title}</a></span>`}
    ${result?.kind === 'run' && html`<span class="muted"><a href="#/work/runs">${result.run.status === 'done' ? 'Done' : result.run.status}</a>${result.run.log.at(-1) ? `: ${result.run.log.at(-1).note.split('\n')[0]}` : ''}</span>`}
  </span>`;
}

/** The recipes for an asset (its kind's) or the project's, as buttons */
export function RecipeBar({ assetId, only, onDone }) {
  const recipes = useApi(assetId ? `recipes?assetId=${encodeURIComponent(assetId)}` : 'recipes');
  if (recipes.error) return html`<span class="error-box">${recipes.error}</span>`;
  const list = (recipes.data?.recipes ?? []).filter(r => (only ? only.includes(r.id) : true));
  if (!list.length) return null;
  return html`<div class="row recipe-bar">${list.map(r => html`<${RecipeButton} key=${r.id} recipe=${r} onDone=${r => (recipes.reload(), onDone?.(r))} />`)}</div>`;
}

/** Recipes by id, for buttons on next steps (loaded once per page) */
export function useRecipes(assetId) {
  const r = useApi(assetId ? `recipes?assetId=${encodeURIComponent(assetId)}` : 'recipes');
  const all = useApi(assetId ? 'recipes' : null);
  const map = new Map([...(all.data?.recipes ?? []), ...(r.data?.recipes ?? [])].map(x => [x.id, x]));
  return { map, reload: () => (r.reload(), all.reload()) };
}

/** What does a next step: a recipe button, a link, or words to copy for Claude */
function ActionFor({ s, recipes, onDone }) {
  const a = s.action;
  const [copied, setCopied] = useState(false);
  if (!a) return null;
  if (a.kind === 'page') return html`<a class="button" href=${`#/${a.route}`}>${a.label ?? 'Open'}</a>`;
  if (a.kind === 'prompt') {
    return html`<button title=${a.text} onClick=${async () => setCopied((await copyText(a.text)) ? 'Copied' : a.text)}>${copied || (a.label ?? 'Copy for Claude')}</button>`;
  }
  const r = recipes?.get(a.recipe);
  if (!r) return html`<span class="muted">recipe ${a.recipe}</span>`;
  return html`<${RecipeButton} recipe=${r} args=${a.args} label=${a.label ?? r.title} onDone=${onDone} />`;
}

/** Next steps, each with what does it; QA issues also get Fix this (a task scoped to them) */
export function SuggestionList({ items, recipes, onDone, empty = 'Nothing to do here.', showAsset = true, limit }) {
  const [fixed, setFixed] = useState({});
  if (!items) return html`<p class="muted">Loading…</p>`;
  if (!items.length) return html`<p class="muted">${empty}</p>`;
  const fix = async s => {
    try {
      const t = await api(`assets/${encodeURIComponent(s.assetId)}/qa-task`, { method: 'POST', body: s.issue });
      setFixed(f => ({ ...f, [s.id]: t }));
    } catch (e) {
      setFixed(f => ({ ...f, [s.id]: { error: e.message } }));
    }
  };
  const shown = limit ? items.slice(0, limit) : items;
  return html`<ul class="suggestions">
    ${shown.map(
      s => html`<li class=${s.level} key=${s.id}>
        <span class="level">${s.level === 'you' ? 'You' : s.level === 'fix' ? 'Fix' : 'Next'}</span>
        <span class="text">${showAsset && s.assetId ? html`<a href=${`#/asset/${s.assetId}`}>${s.assetId}</a>: ` : ''}${s.text}</span>
        <span class="row actions">
          <${ActionFor} s=${s} recipes=${recipes} onDone=${onDone} />
          ${s.issue &&
          (fixed[s.id]?.id
            ? html`<a href=${`#/task/${fixed[s.id].id}`}>Queued</a>`
            : html`<button title="Queue a task for Claude, scoped to the frames this flags, with the issue marked on them" onClick=${() => fix(s)}>Fix this</button>`)}
          ${fixed[s.id]?.error && html`<span class="error-box">${fixed[s.id].error}</span>`}
        </span>
      </li>`
    )}
    ${limit && items.length > limit && html`<li class="muted">… and ${items.length - limit} more</li>`}
  </ul>`;
}

/** Recipe runs on the server: each step, where it waits, what it logged */
export function RunsList({ assetId, limit = 20, compact }) {
  const runs = useApi(`runs?limit=${limit}${assetId ? `&assetId=${encodeURIComponent(assetId)}` : ''}`, { interval: 4000 });
  if (runs.error) return html`<p class="error-box">${runs.error}</p>`;
  if (!runs.data) return html`<p class="muted">Loading…</p>`;
  if (!runs.data.length) return html`<p class="muted">No recipe runs yet. Free and paid recipes that need no judgement run here; the rest go to the queue.</p>`;
  const stop = async id => {
    await api(`runs/${id}/stop`, { method: 'POST', body: {} }).catch(() => {});
    runs.reload();
  };
  return html`<table class="runs">
    <tr>${!compact && html`<th>Run</th>`}<th>Recipe</th><th>Asset</th><th>Status</th>${!compact && html`<th>Steps</th><th>Last</th><th></th>`}</tr>
    ${runs.data.map(r => {
      const waiting = r.waitingOn?.startsWith('request:') ? r.waitingOn.slice(8) : undefined;
      return html`<tr key=${r.id}>
        ${!compact && html`<td class="mono" title=${fmtTime(r.createdAt)}>${r.id}</td>`}
        <td>${r.title}</td>
        <td>${r.assetId ? html`<a href=${`#/asset/${r.assetId}`}>${r.assetId}</a>` : '—'}</td>
        <td><span class=${`pill ${r.status === 'done' ? 'done' : r.status === 'failed' || r.status === 'interrupted' ? 'failed' : r.status === 'waiting' ? 'review' : r.status === 'stopped' ? 'cancelled' : 'queued'}`}>${r.status}</span>
          ${waiting && html` <a href=${`#/request/${waiting}`}>answer it</a>`}</td>
        ${!compact &&
        html`<td>${r.steps.map(s => html`<span class=${`step ${s.state}`} title=${s.paid ? 'paid' : ''}>${s.title}</span>`)}</td>
          <td class="clip" title=${r.log.map(l => `${l.step}: ${l.note}`).join('\n')}>${r.error ?? r.log.at(-1)?.note.split('\n')[0] ?? ''}</td>
          <td>${r.status === 'waiting' && html`<button onClick=${() => stop(r.id)}>Stop</button>`}</td>`}
      </tr>`;
    })}
  </table>`;
}

const NOTIFY_KEY = 'atelier.notify';
export const notificationsOn = () => typeof Notification !== 'undefined' && Notification.permission === 'granted' && localStorage.getItem(NOTIFY_KEY) !== 'off';

/** Ask for permission (needs a click) and remember the choice */
export async function setNotifications(on) {
  if (typeof Notification === 'undefined') return false;
  if (!on) {
    localStorage.setItem(NOTIFY_KEY, 'off');
    return false;
  }
  localStorage.removeItem(NOTIFY_KEY);
  const p = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  return p === 'granted';
}

/**
 * Browser notifications while the web app is open: a task reaching review or
 * blocked, and a recipe run finishing. Compares each status poll with the last.
 */
export function useNotifications(status, name) {
  const seen = useRef();
  useEffect(() => {
    if (!status) return;
    const reviews = new Map((status.reviews ?? []).map(t => [t.id, t]));
    const last = status.runs?.last;
    const prev = seen.current;
    seen.current = { reviews, run: last ? `${last.id}:${last.status}` : undefined };
    if (!prev || !notificationsOn()) return;
    const say = (title, body, hash) => {
      try {
        const n = new Notification(title, { body, icon: '/atelier-icon.png', tag: hash });
        n.onclick = () => (window.focus(), (location.hash = hash));
      } catch {
        // notifications can be refused at any time
      }
    };
    for (const [id, t] of reviews) {
      const before = prev.reviews.get(id);
      if (!before || before.status !== t.status) say(`${name}: ${t.status === 'review' ? 'ready for review' : 'Claude asks'}`, t.title, `#/task/${id}`);
    }
    if (last && seen.current.run !== prev.run) say(`${name}: ${last.recipe} ${last.status}`, last.assetId ?? '', '#/work/runs');
  }, [status]);
}
