// Atelier companion web app. Preact + htm, served without a build step.
import { h, render } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { ModelCard, ModelPage } from './model.js';
import { MotionsPage } from './motions.js';
import { fmtAmount, fmtUsd, runPrompt, unitsText } from './ui/common.js';
import { BalanceList } from './ui/meters.js';
import { CandidateGrid } from './ui/gallery.js';
import { ExportPlayer } from './ui/export-player.js';

const html = htm.bind(h);

// -----------------------------------------------------------------------------
// Data
// -----------------------------------------------------------------------------

async function api(path, opts = {}) {
  const res = await fetch(`/api/${path}`, {
    method: opts.method ?? 'GET',
    headers: opts.body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
  return data;
}

function useApi(path, { interval } = {}) {
  const [state, setState] = useState({ data: undefined, error: undefined });
  const load = useCallback(async () => {
    if (!path) return;
    try {
      setState({ data: await api(path), error: undefined });
    } catch (e) {
      setState(s => ({ data: s.data, error: e.message }));
    }
  }, [path]);
  useEffect(() => {
    load();
    if (!interval) return;
    const t = setInterval(load, interval);
    return () => clearInterval(t);
  }, [load, interval]);
  return { ...state, reload: load };
}

function useRoute() {
  const [hash, setHash] = useState(location.hash || '#/');
  useEffect(() => {
    const on = () => setHash(location.hash || '#/');
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash.slice(1).split('?')[0].split('/').filter(Boolean);
}

/** The query part of the hash: #/task/new?asset=hero → { asset: 'hero' } */
function hashQuery() {
  return Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] ?? ''));
}

const fmtTime = t => (t ? new Date(t).toLocaleString() : '');

// -----------------------------------------------------------------------------
// Shell
// -----------------------------------------------------------------------------

/** Other running Atelier web apps (one per project), with requests waiting in them */
function ProjectSwitcher({ instances, name }) {
  const others = (instances ?? []).filter(i => !i.self);
  if (!others.length) return html`<span class="project">${name}</span>`;
  return html`<select
    class="project"
    aria-label="Project"
    value="self"
    onChange=${e => e.target.value !== 'self' && (location.href = `${e.target.value}/#/inbox`)}
  >
    <option value="self">${name}</option>
    ${others.map(i => html`<option value=${i.url}>${i.name}${i.openRequests ? ` (${i.openRequests} waiting)` : ''}</option>`)}
  </select>`;
}

function App() {
  const route = useRoute();
  const status = useApi('status', { interval: 5000 });
  const instances = useApi('instances', { interval: 10000 });
  const page = route[0] ?? '';
  const name = status.data?.project.name ?? '';
  const render = status.data?.style.render;
  useEffect(() => {
    if (name) document.title = `${name} · Atelier`;
  }, [name]);
  // pixel art is enlarged with hard edges; painted styles are smoothed (style.css)
  useEffect(() => {
    if (render) document.documentElement.dataset.render = render;
  }, [render]);
  let body;
  if (page === '') body = html`<${Dashboard} status=${status} />`;
  else if (page === 'inbox') body = html`<${Inbox} others=${(instances.data ?? []).filter(i => !i.self && i.openRequests)} />`;
  else if (page === 'assets') body = html`<${Assets} />`;
  else if (page === 'asset') body = html`<${AssetPage} id=${route[1]} key=${location.hash} />`;
  else if (page === 'rig') body = html`<${RigPage} assetId=${route[1]} key=${route[1]} />`;
  else if (page === 'model') body = html`<${ModelPage} assetId=${route[1]} key=${route[1]} />`;
  else if (page === 'motions') body = html`<${MotionsPage} />`;
  else if (page === 'new-asset') body = html`<${NewAsset} />`;
  else if (page === 'new-reference') body = html`<${NewReference} />`;
  else if (page === 'history') body = html`<${History} assetId=${route[1]} key=${route[1]} />`;
  else if (page === 'style') body = html`<${StyleGuide} />`;
  else if (page === 'request') body = html`<${RequestPage} id=${route[1]} key=${route[1]} onDone=${status.reload} />`;
  else if (page === 'queue') body = html`<${Queue} />`;
  else if (page === 'task') body = html`<${TaskPage} id=${route[1]} key=${location.hash} onChange=${status.reload} />`;
  else if (page === 'export') body = html`<${ExportPage} assetId=${route[1]} key=${route[1]} />`;
  else body = html`<p>Not found</p>`;
  const waiting = status.data?.tasks?.waiting ?? 0;
  const open = (status.data?.openRequests ?? 0) + waiting;
  const queued = status.data?.tasks?.queued ?? 0;
  const nav = (href, label, extra) =>
    html`<a href=${href} class=${(href === '#/' ? page === '' : `#/${page}` === href) ? 'active' : ''}>${label}${extra}</a>`;
  return html`
    <header class="top">
      <span class="brand"><img class="logo-icon" src="/atelier-icon.png" alt="" />Atelier</span>
      <${ProjectSwitcher} instances=${instances.data} name=${name} />
      <nav>
        ${nav('#/', 'Dashboard')} ${nav('#/inbox', 'Inbox', open ? html`<span class="badge">${open}</span>` : null)}
        ${nav('#/queue', 'Queue', queued ? html`<span class="badge quiet" title="Queued for Claude">${queued}</span>` : null)}
        ${nav('#/assets', 'Assets')} ${nav('#/motions', 'Motions')} ${nav('#/style', 'Style guide')} ${nav('#/history', 'History')}
      </nav>
      ${status.error && html`<span class="error-box">${status.error}</span>`}
    </header>
    <main>${body}</main>
  `;
}

// -----------------------------------------------------------------------------
// Dashboard
// -----------------------------------------------------------------------------

function Dashboard({ status }) {
  const s = status.data;
  const jobs = useApi('jobs?limit=15', { interval: 5000 });
  const ledger = useApi('ledger?limit=15', { interval: 10000 });
  if (!s) return html`<p class="muted">Loading…</p>`;
  const b = s.budget;
  return html`
    <h1>Dashboard</h1>
    <div class="grid">
      <div class="card">
        <h2>This session</h2>
        <div class="stat">${fmtUsd(b.session.usd)}</div>
        <div class="muted">${b.session.calls} paid call(s) · ${unitsText(b.session.units)}</div>
        <div class="muted" style="margin-top:6px">
          Cap: ${b.caps.perSessionUsd != null ? fmtUsd(b.caps.perSessionUsd) : 'none'}
          ${Object.entries(b.caps.perSessionUnits).map(([k, v]) => html` · ${k} ≤ ${v}`)}
        </div>
        ${b.exceeded.length > 0 && html`<p class="error-box">Reached: ${b.exceeded.join(', ')}</p>`}
      </div>
      <div class="card">
        <h2>Today</h2>
        <div class="stat">${fmtUsd(b.today?.usd)}</div>
        <div class="muted">${b.today?.calls ?? 0} paid call(s) · ${unitsText(b.today?.units)}</div>
        <div class="muted" style="margin-top:6px">
          Cap: ${b.caps.perDayUsd != null ? fmtUsd(b.caps.perDayUsd) : 'none'}
          ${Object.entries(b.caps.perDayUnits ?? {}).map(([k, v]) => html` · ${k} ≤ ${v}`)}
        </div>
        ${b.run && html`<div class="muted" style="margin-top:6px">Queue run: ${fmtUsd(b.run.spent.usd)} of ${fmtUsd(b.run.budgetUsd)}</div>`}
      </div>
      <div class="card">
        <h2>All time</h2>
        <div class="stat">${fmtUsd(b.allTime.usd)}</div>
        <div class="muted">${b.allTime.calls} paid call(s) · ${unitsText(b.allTime.units)}</div>
        <p class="muted" style="margin:6px 0 0">USD for credits and generations uses budgets.usdPerUnit in atelier.json.</p>
      </div>
      <div class="card">
        <h2>Providers</h2>
        <dl class="kv">
          ${Object.entries(s.keys).map(([k, v]) => html`<dt>${k}</dt><dd>${v ? 'key set' : html`<span class="muted">no key</span>`}</dd>`)}
        </dl>
      </div>
      <div class="card">
        <h2>Work</h2>
        <dl class="kv">
          <dt>Assets</dt><dd><a href="#/assets">${s.assets}</a></dd>
          <dt>Pending jobs</dt><dd>${s.pendingJobs}</dd>
          <dt>Open requests</dt><dd><a href="#/inbox">${s.openRequests}</a></dd>
          <dt>Tasks</dt><dd><a href="#/queue">${s.tasks?.queued ?? 0} queued · ${s.tasks?.waiting ?? 0} for you</a></dd>
          <dt>Render</dt><dd>${s.style.render} · ${s.style.projection}</dd>
        </dl>
      </div>
    </div>
    <${Balances} />
    <div class="grid" style="margin-top:16px;grid-template-columns:repeat(auto-fill,minmax(480px,1fr))">
      <div class="card">
        <h2>Recent jobs</h2>
        <table>
          <tr><th>Job</th><th>Asset</th><th>Kind</th><th>Provider</th><th>Status</th></tr>
          ${(jobs.data ?? []).map(
            j => html`<tr>
              <td title=${fmtTime(j.createdAt)}>${j.id}</td>
              <td><a href=${`#/asset/${j.assetId}`}>${j.assetId}</a></td>
              <td>${j.kind}</td>
              <td>${j.provider}</td>
              <td><span class=${`pill ${j.status}`} title=${j.error ?? ''}>${j.status}</span></td>
            </tr>`
          )}
        </table>
      </div>
      <div class="card">
        <h2>Cost ledger</h2>
        <table>
          <tr><th>When</th><th>Provider</th><th>Op</th><th>Amount</th><th>USD</th></tr>
          ${(ledger.data ?? []).map(
            e => html`<tr>
              <td>${fmtTime(e.time)}</td>
              <td>${e.provider}</td>
              <td>${e.op}${e.assetId ? html` · <a href=${`#/asset/${e.assetId}`}>${e.assetId}</a>` : ''}</td>
              <td>${Math.round(e.amount * 1000) / 1000} ${e.unit}</td>
              <td>${e.usd == null ? '—' : fmtUsd(e.usd)}${e.estimated ? '*' : ''}</td>
            </tr>`
          )}
        </table>
      </div>
    </div>
  `;
}

/** One bar per provider meter: what's left of the allowance (checking is free at every provider) */
function Balances() {
  const [path, setPath] = useState('balance');
  const balance = useApi(path);
  const refresh = () => (path === 'balance' ? setPath('balance?refresh=1') : balance.reload());
  return html`
    <div class="card" style="margin-top:16px">
      <div class="row" style="justify-content:space-between">
        <h2 style="margin:0">Balances</h2>
        <button onClick=${refresh}>Refresh</button>
      </div>
      ${balance.error && html`<p class="error-box">${balance.error}</p>`}
      ${!balance.data && !balance.error && html`<p class="muted">Checking…</p>`}
      ${balance.data && html`<${BalanceList} list=${balance.data} />`}
    </div>
  `;
}

// -----------------------------------------------------------------------------
// Inbox
// -----------------------------------------------------------------------------

function Inbox({ others = [] }) {
  const open = useApi('requests?status=pending', { interval: 3000 });
  const all = useApi('requests', { interval: 10000 });
  const tasks = useApi('tasks?status=review,blocked,queued,claimed', { interval: 4000 });
  const done = (all.data ?? []).filter(r => r.status !== 'pending').slice(0, 20);
  const forYou = (tasks.data ?? []).filter(t => t.status === 'review' || t.status === 'blocked');
  const forClaude = (tasks.data ?? []).filter(t => t.status === 'queued' || t.status === 'claimed');
  const nothing = !open.data?.length && !forYou.length;
  return html`
    <h1>Inbox</h1>
    ${others.map(
      i => html`<div class="notice" style="margin-bottom:12px">
        ${i.openRequests} request(s) waiting in <strong>${i.name}</strong>: <a href=${`${i.url}/#/inbox`}>open its inbox</a>
      </div>`
    )}
    <div class="lanes">
      <div class="card">
        <h2>Waiting for you</h2>
        ${nothing && html`<p class="muted">Nothing to do. Claude sends you links here when it needs a pick or a review, and finished tasks wait here for you to accept.</p>`}
        <table>
          ${(open.data ?? []).map(
            r => html`<tr>
              <td><a href=${`#/request/${r.id}`}>${r.title}</a></td>
              <td>${r.kind}</td>
              <td class="muted">${fmtTime(r.createdAt)}</td>
            </tr>`
          )}
          ${forYou.map(
            t => html`<tr>
              <td><a href=${`#/task/${t.id}`}>${t.title}</a></td>
              <td><span class=${`pill ${t.status}`}>${t.status === 'review' ? 'task to review' : 'Claude asks'}</span></td>
              <td class="muted">${fmtTime(t.updatedAt)}</td>
            </tr>`
          )}
        </table>
      </div>
      <div class="card">
        <h2>Queued for Claude</h2>
        ${!forClaude.length && html`<p class="muted">No tasks queued. Write one on the <a href="#/queue">Queue</a> page, or with New task on an asset.</p>`}
        <table>
          ${forClaude.map(
            t => html`<tr>
              <td><a href=${`#/task/${t.id}`}>${t.title}</a></td>
              <td><span class=${`pill ${t.status}`}>${t.status === 'claimed' ? (t.claimLive ? 'in progress' : 'stalled') : 'queued'}</span></td>
              <td class="muted">${t.estimate.text}</td>
            </tr>`
          )}
        </table>
        ${forClaude.length > 0 && html`<p class="muted" style="margin:8px 0 0">Ask Claude: “Using Atelier, complete the queued tasks”. The <a href="#/queue">Queue</a> page can copy a prompt with a budget.</p>`}
      </div>
    </div>
    ${done.length > 0 &&
    html`<div class="card" style="margin-top:16px">
      <h2>Recent requests</h2>
      <table>
        ${done.map(
          r => html`<tr>
            <td><a href=${`#/request/${r.id}`}>${r.title}</a></td>
            <td><span class=${`pill ${r.status}`}>${r.status}</span></td>
            <td class="muted">${fmtTime(r.updatedAt)}</td>
          </tr>`
        )}
      </table>
    </div>`}
  `;
}

// -----------------------------------------------------------------------------
// Assets
// -----------------------------------------------------------------------------

function AssetThumb({ a }) {
  return html`<a class="thumb" href=${`#/asset/${a.id}`}>
    <div class=${`img checker${a.pixel ? ' crisp' : ''}`}>${a.thumbnail ? html`<img src=${a.thumbnail} alt="" />` : html`<span class="muted">no frames</span>`}</div>
    <div class="row" style="justify-content:space-between;margin-top:6px">
      <strong>${a.id}</strong>${a.reference ? html`<span class="pill">${a.kind}</span>` : html`<span class=${`pill ${a.status}`}>${a.status}</span>`}
    </div>
    ${a.reference
      ? html`<div class="muted clip" title=${a.description}>${a.description}</div>`
      : html`<div class="muted">${a.canvas.width}×${a.canvas.height} · ${a.animations.length} anim · ${a.directions.length} dir${a.references.length ? ' · from a reference' : ''}</div>`}
    ${a.export?.stale && html`<div class="stale" title=${a.export.changesSince.join('\n')}>changed since export</div>`}
  </a>`;
}

function Assets() {
  const assets = useApi('assets', { interval: 10000 });
  if (assets.error) return html`<p class="error-box">${assets.error}</p>`;
  const list = assets.data ?? [];
  const refs = list.filter(a => a.reference);
  return html`
    <div class="row" style="justify-content:space-between">
      <h1>Assets</h1>
      <a class="button primary" href="#/new-asset" title="Describe a new asset: the record is made now, the drawing is queued for Claude">New asset</a>
    </div>
    ${assets.data && !list.filter(a => !a.reference).length && html`<div class="empty-state"><img class="logo-empty" src="/atelier-logo.png" alt="Atelier" /><p class="muted">No assets yet. Describe one with New asset, or ask Claude for one.</p></div>`}
    <div class="thumbs">${list.filter(a => !a.reference).map(a => html`<${AssetThumb} a=${a} key=${a.id} />`)}</div>
    <div class="row" style="justify-content:space-between;margin-top:24px">
      <h2 style="margin:0">References and mockups</h2>
      <a class="button" href="#/new-reference" title="Add an image to work from: a mockup, concept art, a character sheet">New reference</a>
    </div>
    <p class="muted" style="margin-top:4px">Art direction, never exported. Box or mask what you like on one to cut it out, or queue a task for variations, a turnaround or poses. New assets can be drawn from them.</p>
    ${!refs.length && html`<p class="muted">None yet.</p>`}
    <div class="thumbs">${refs.map(a => html`<${AssetThumb} a=${a} key=${a.id} />`)}</div>
  `;
}

/** #/new-reference: images uploaded as a reference asset (free), optionally cut into the figures on a sheet */
function NewReference() {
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
      <a class="back" href="#/assets" title="Back to assets" aria-label="Back to assets">‹</a>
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

/** The asset viewer; with ?task=<id> its markup tools work on that task (from the Task page) */
const COMMON_CANVASES = { pixel: [16, 24, 32, 48, 64, 96, 128], other: [64, 96, 128, 192, 256, 384] };

/**
 * #/new-asset: the brief. The asset record is created at once (free) with the canvas, directions and
 * mirroring; drawing it, and the animations wanted, become a brief task in the queue.
 */
function NewAsset() {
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
      <a class="back" href="#/assets" title="Back to assets" aria-label="Back to assets">‹</a>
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
          <${BriefAnimations} value=${animations} motions=${o.motions} onChange=${setAnimations} />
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

function AssetPage({ id }) {
  const query = useMemo(() => hashQuery(), []);
  const task = useApi(query.task ? `tasks/${query.task}` : null);
  if (query.task && task.error) return html`<p class="error-box">${task.error}</p>`;
  if (query.task && !task.data) return html`<p class="muted">Loading…</p>`;
  const t = task.data?.task;
  const at = t && (t.annotations[0]?.at ?? t.attachments.maskAt ?? t.attachments.paintoverAt);
  const [anim, dir, frame] = at?.split('/') ?? [t?.scope?.animation, t?.scope?.directions?.[0]];
  const onRaw = t && !t.annotations.length && (t.attachments.maskAt || t.attachments.paintoverAt);
  const initial = t ? { stage: onRaw ? 'raw' : t.scope?.stage, anim, dir, frame: frame ? Number(frame) : undefined } : undefined;
  return html`<${AssetEditor} assetId=${id} target=${t ? { task: task.data } : undefined} initial=${initial} />`;
}

// -----------------------------------------------------------------------------
// Export preview: the last export through the real packages (the Phase 1 Atlas preview)
// -----------------------------------------------------------------------------

function ExportPage({ assetId }) {
  const bundle = useApi(`assets/${encodeURIComponent(assetId)}/export-preview`);
  return html`
    <div class="row" style="margin-bottom:12px">
      <a class="back" href=${`#/asset/${encodeURIComponent(assetId)}`} title="Back to the asset" aria-label="Back to the asset">‹</a>
      <h1 style="margin:0">${assetId}: export preview</h1>
    </div>
    <p class="muted" style="margin-top:0">
      The exported content list (exports/${assetId}/${assetId}.content.json), loaded through content-manager → texture-atlas → sprite, as the game loads it.
      ${bundle.data?.exportedAt && ` Exported ${fmtTime(bundle.data.exportedAt)}.`}
      ${bundle.data && ` Packages: ${bundle.data.scripts.map(s => `${s.name} (${s.from})`).join(', ')}.`}
    </p>
    ${bundle.error && html`<p class="error-box">${bundle.error}</p>`}
    ${!bundle.data && !bundle.error && html`<p class="muted">Loading…</p>`}
    ${bundle.data && html`<div class="card"><${ExportPlayer} bundle=${bundle.data} /></div>`}
  `;
}

// -----------------------------------------------------------------------------
// History
// -----------------------------------------------------------------------------

const fmtCost = c => (c ? `${Math.round(c.amount * 1000) / 1000} ${c.unit}${c.usd != null ? ` (${fmtUsd(c.usd)})` : ''}` : '');

/** Provenance: every generation and operation, newest first. The ids are what asset_revert takes. */
function History({ assetId }) {
  const history = useApi(assetId ? `history?assetId=${encodeURIComponent(assetId)}` : 'history', { interval: 10000 });
  const assets = useApi('assets');
  const [op, setOp] = useState('');
  const [search, setSearch] = useState('');
  const entries = history.data ?? [];
  const ops = [...new Set(entries.map(e => e.op))].sort();
  const words = search.toLowerCase();
  const shown = entries.filter(e => (!op || e.op === op) && (!words || `${e.id} ${e.op} ${e.note ?? ''} ${e.provider ?? ''} ${e.task ?? ''}`.toLowerCase().includes(words)));
  return html`
    <h1>History</h1>
    <div class="row" style="margin-bottom:12px">
      <select aria-label="Asset" value=${assetId ?? ''} onChange=${e => (location.hash = e.target.value ? `#/history/${encodeURIComponent(e.target.value)}` : '#/history')}>
        <option value="">Every asset</option>
        ${(assets.data ?? []).map(a => html`<option value=${a.id}>${a.id}</option>`)}
      </select>
      <select aria-label="Operation" value=${op} onChange=${e => setOp(e.target.value)}>
        <option value="">Every operation</option>
        ${ops.map(o => html`<option value=${o}>${o}</option>`)}
      </select>
      <input type="text" aria-label="Search" placeholder="Search notes and ids" value=${search} onInput=${e => setSearch(e.target.value)} />
      <span class="muted">${shown.length} of the latest ${entries.length}</span>
    </div>
    ${history.error && html`<p class="error-box">${history.error}</p>`}
    <div class="card">
      ${history.data && !shown.length && html`<p class="muted">Nothing here yet.</p>`}
      ${shown.length > 0 &&
      html`<table class="history-table">
        <tr><th>When</th><th>Operation</th><th>Asset</th><th>Provider</th><th>Note</th><th>Cost</th><th>Task</th><th>Id</th></tr>
        ${shown.map(
          e => html`<tr>
            <td style="white-space:nowrap">${fmtTime(e.time)}</td>
            <td>${e.op}</td>
            <td>${e.assetId ? html`<a href=${`#/asset/${e.assetId}`}>${e.assetId}</a>` : ''}</td>
            <td>${e.provider ?? ''}</td>
            <td title=${e.affectsExport === false ? "Leaves the export as it was" : ''}>${e.note ?? ''}</td>
            <td style="white-space:nowrap">${fmtCost(e.cost)}</td>
            <td class="mono">${e.task ? html`<a href=${`#/task/${e.task}`}>${e.task}</a>` : ''}</td>
            <td class="mono">${e.id}</td>
          </tr>`
        )}
      </table>`}
    </div>
  `;
}

// -----------------------------------------------------------------------------
// Style guide
// -----------------------------------------------------------------------------

const ENFORCE = {
  off: 'Off: use it only where asked',
  warn: 'Warn about colours off the palette',
  quantise: 'Snap every normalised frame to it',
};

function StyleGuide() {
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
    <h1>Style guide</h1>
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

// -----------------------------------------------------------------------------
// Task queue (Phase 5): work you write for Claude to do in a later conversation
// -----------------------------------------------------------------------------

const TASK_KINDS = {
  edit: 'Change existing frames',
  regenerate: 'Redo an animation or a direction',
  animate: 'Add an animation',
  variations: 'More options to pick from',
  reference: 'Cut out, vary or turn a reference image',
  pose: 'Joints or a motion changed: redraw',
  brief: 'A new asset',
  note: 'Anything else, in words',
};
const TASK_MODES = {
  auto: 'Generate, normalise and QA, then leave it for review',
  candidates: 'Stop at a pick: generate variations for you to choose from',
  plan: 'Spend nothing: write a plan and an estimate first',
};
const STATUS_LABEL = { draft: 'draft', queued: 'queued', claimed: 'in progress', review: 'to review', done: 'done', blocked: 'Claude asks', cancelled: 'cancelled' };

/** The words to paste into a conversation for these tasks */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function TaskRows({ tasks, selectable, selected, onToggle, draggable, onMove }) {
  const dragRef = useRef();
  return html`<table class="tasks">
    ${tasks.map(
      (t, i) => html`<tr
        draggable=${draggable ? 'true' : 'false'}
        class=${draggable ? 'drag' : ''}
        onDragStart=${e => ((dragRef.current = i), (e.dataTransfer.effectAllowed = 'move'))}
        onDragOver=${e => draggable && e.preventDefault()}
        onDrop=${e => (e.preventDefault(), dragRef.current !== undefined && onMove(dragRef.current, i), (dragRef.current = undefined))}
      >
        ${draggable && html`<td class="grip" title="Drag to reorder">⋮⋮</td>`}
        ${selectable && html`<td><input type="checkbox" aria-label=${`Select ${t.title}`} checked=${selected.includes(t.id)} onChange=${() => onToggle(t.id)} /></td>`}
        <td class="tthumb">${t.thumbnail ? html`<img class="pix checker" src=${t.thumbnail} alt="" />` : ''}</td>
        <td>
          <a href=${`#/task/${t.id}`}>${t.title}</a>
          <div class="muted">${t.kind}${t.assetId ? ` · ${t.assetId}` : ''} · ${t.mode}${t.maxUsd != null ? ` · cap ${fmtUsd(t.maxUsd)}` : ''}${!t.ready ? ' · waiting on another task' : ''}</div>
        </td>
        <td class="muted" title=${t.estimate.note}>${t.estimate.text}</td>
        <td><span class=${`pill ${t.status}`}>${t.status === 'claimed' && !t.claimLive ? 'stalled' : STATUS_LABEL[t.status]}</span></td>
        ${draggable &&
        html`<td class="nowrap">
          <button class="icon" title="Move up" aria-label="Move up" disabled=${i === 0} onClick=${() => onMove(i, i - 1)}>↑</button>
          <button class="icon" title="Move down" aria-label="Move down" disabled=${i === tasks.length - 1} onClick=${() => onMove(i, i + 1)}>↓</button>
        </td>`}
      </tr>`
    )}
  </table>`;
}

function Queue() {
  const tasks = useApi('tasks', { interval: 4000 });
  const [selected, setSelected] = useState([]);
  const [budget, setBudget] = useState('');
  const [batch, setBatch] = useState();
  const [message, setMessage] = useState();
  const [error, setError] = useState();
  const all = tasks.data ?? [];
  const queued = all.filter(t => t.status === 'queued' || t.status === 'claimed');
  const forYou = all.filter(t => t.status === 'review' || t.status === 'blocked');
  const drafts = all.filter(t => t.status === 'draft');
  const finished = all.filter(t => t.status === 'done' || t.status === 'cancelled').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 20);
  const chosen = selected.filter(id => queued.some(t => t.id === id));

  useEffect(() => {
    const ids = chosen.length ? chosen : queued.filter(t => t.status === 'queued').map(t => t.id);
    if (!ids.length) return setBatch(undefined);
    let live = true;
    api(`tasks/estimate?ids=${ids.join(',')}`).then(b => live && setBatch(b.batch)).catch(() => {});
    return () => (live = false);
  }, [chosen.join(','), queued.map(t => `${t.id}:${t.rev}`).join(',')]);

  const toggle = id => setSelected(s => (s.includes(id) ? s.filter(x => x !== id) : [...s, id]));
  const move = async (from, to) => {
    if (to < 0 || to >= queued.length || from === to) return;
    const ids = queued.map(t => t.id);
    const [id] = ids.splice(from, 1);
    ids.splice(to, 0, id);
    try {
      await api('tasks/order', { method: 'POST', body: { ids } });
      await tasks.reload();
    } catch (e) {
      setError(e.message);
    }
  };
  const copy = async () => {
    const text = runPrompt(chosen, budget ? Number(budget) : undefined);
    setMessage((await copyText(text)) ? `Copied: “${text}”` : `Copy this: “${text}”`);
  };
  const batchText = batch
    ? `${fmtUsd(batch.usd)}${Object.entries(batch.units).filter(([k]) => !k.endsWith(':usd')).map(([k, v]) => ` · ${v} ${k.split(':')[1]} (${k.split(':')[0]})`).join('')}${batch.unpriced ? ` · ${batch.unpriced} without a USD figure` : ''}`
    : '';
  const over = batch && budget && batch.usd > Number(budget);

  return html`
    <div class="row" style="justify-content:space-between">
      <h1>Queue</h1>
      <a class="button primary" href="#/task/new">New task</a>
    </div>
    ${tasks.error && html`<p class="error-box">${tasks.error}</p>`}
    <div class="card">
      <h2>Queued for Claude</h2>
      ${!queued.length && html`<div class="empty-state"><img class="logo-empty" src="/atelier-logo.png" alt="Atelier" /><p class="muted">Nothing queued. Write a task here or with New task on an asset, then queue it. Claude does them in a later conversation.</p></div>`}
      ${queued.length > 0 &&
      html`<${TaskRows} tasks=${queued} selectable selected=${selected} onToggle=${toggle} draggable onMove=${move} />
        <div class="row run-bar">
          <span>${chosen.length ? `${chosen.length} selected` : 'All queued'}: estimate <strong>${batchText || '…'}</strong></span>
          <label class="row" style="gap:4px">budget $<input type="number" min="0" step="0.5" style="width:80px" value=${budget} onInput=${e => setBudget(e.target.value)} aria-label="Budget in USD" /></label>
          <button class="primary" onClick=${copy}>Copy prompt</button>
          ${over && html`<span class="warn-text">The estimate is over the budget: Claude does the tasks that fit, in this order.</span>`}
        </div>
        <p class="muted" style="margin:6px 0 0">Drag rows (or use the arrows) to set the order Claude works in. Paste the prompt into a conversation with Atelier connected. Estimates come from recent spend or list prices.</p>`}
      ${message && html`<p class="muted">${message}</p>`}
      ${error && html`<p class="error-box">${error}</p>`}
    </div>
    <div class="card" style="margin-top:16px">
      <h2>Waiting for you</h2>
      ${!forYou.length && html`<p class="muted">Nothing. Finished tasks and Claude's questions land here.</p>`}
      ${forYou.length > 0 && html`<${TaskRows} tasks=${forYou} />`}
    </div>
    ${drafts.length > 0 &&
    html`<div class="card" style="margin-top:16px">
      <h2>Drafts</h2>
      <p class="muted" style="margin-top:0">Not queued yet. Claude's suggestions start here too.</p>
      <${TaskRows} tasks=${drafts} />
    </div>`}
    ${finished.length > 0 &&
    html`<div class="card" style="margin-top:16px">
      <h2>Finished</h2>
      <${TaskRows} tasks=${finished} />
    </div>`}
  `;
}

/** Read a picked file as a data URL */
const readDataUrl = file =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

/** The animations a brief asks for: name, frames, fps and beats, or a skeleton motion to follow */
function BriefAnimations({ value, onChange, motions = [] }) {
  const set = (i, k, v) => onChange(value.map((a, j) => (j === i ? { ...a, [k]: v } : a)));
  return html`<div class="stack brief-anims">
    ${value.map(
      (a, i) => html`<div class="row brief-anim">
        <input type="text" style="width:100px" value=${a.name} placeholder="name" aria-label="Animation name" onInput=${e => set(i, 'name', e.target.value.trim())} />
        <label class="row" style="gap:3px">frames <input type="number" min="1" max="64" style="width:56px" value=${a.frames ?? ''} onInput=${e => set(i, 'frames', e.target.value ? Number(e.target.value) : undefined)} /></label>
        <label class="row" style="gap:3px">fps <input type="number" min="1" max="60" style="width:56px" value=${a.fps ?? ''} onInput=${e => set(i, 'fps', e.target.value ? Number(e.target.value) : undefined)} /></label>
        <select value=${a.motion ?? ''} aria-label="Skeleton motion" onChange=${e => set(i, 'motion', e.target.value || undefined)}>
          <option value="">described in words</option>
          ${[...new Map(motions.map(m => [m.motion, m])).values()].map(m => html`<option value=${m.motion}>${m.kind === '3d' ? '3D motion' : 'skeleton motion'}: ${m.motion}</option>`)}
        </select>
        <input type="text" style="flex:1;min-width:160px" value=${a.beats ?? ''} placeholder="beats: contact on 1 and 5, arms swing opposite" aria-label="Beats" onInput=${e => set(i, 'beats', e.target.value || undefined)} />
        <button class="icon" title="Remove" aria-label="Remove animation" onClick=${() => onChange(value.filter((_, j) => j !== i))}>×</button>
      </div>`
    )}
    <div><button onClick=${() => onChange([...value, { name: value.length ? '' : 'walk', frames: 8, fps: 10 }])}>Add an animation</button></div>
  </div>`;
}

/**
 * Before and after for one part of a task's scope: a wipe slider, onion skin (before over after) or side
 * by side, playing through the frames.
 */
function CompareViewer({ pairs, pixel }) {
  const list = pairs.filter(p => p.before.length && p.now.length);
  const [ki, setKi] = useState(0);
  const pair = list[Math.min(ki, list.length - 1)];
  const [mode, setMode] = useState('slider');
  const [split, setSplit] = useState(0.5);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [imgs, setImgs] = useState({ before: [], after: [] });
  const canvasRef = useRef();
  const dragRef = useRef(false);
  useEffect(() => {
    if (!pair) return;
    let live = true;
    Promise.all([loadImages(pair.before), loadImages(pair.now)]).then(([before, after]) => live && (setImgs({ before, after }), setFrame(0)));
    return () => (live = false);
  }, [pair?.key, pair?.now.join('|')]);
  const n = Math.max(imgs.before.length, imgs.after.length);
  useEffect(() => {
    if (!playing || n < 2) return;
    const t = setInterval(() => setFrame(f => (f + 1) % n), 1000 / 8);
    return () => clearInterval(t);
  }, [playing, n]);
  useLayoutEffect(() => {
    const c = canvasRef.current;
    const b = imgs.before[frame % (imgs.before.length || 1)];
    const a = imgs.after[frame % (imgs.after.length || 1)];
    if (!c || !(a || b)) return;
    const w = Math.max(a?.naturalWidth ?? 0, b?.naturalWidth ?? 0);
    const h = Math.max(a?.naturalHeight ?? 0, b?.naturalHeight ?? 0);
    const target = 320;
    const sc = pixel ? Math.max(1, Math.floor(target / Math.max(w, h))) : target / Math.max(w, h);
    const cw = Math.round(w * sc);
    const ch = Math.round(h * sc);
    const gap = 12;
    const W = mode === 'side' ? cw * 2 + gap : cw;
    const ctx = beginViewerDraw(c, W, ch);
    ctx.imageSmoothingEnabled = !pixel;
    const tile = pixel ? Math.max(8, Math.round(2 * sc)) : 12;
    const put = (img, x, alpha = 1) => {
      if (!img) return;
      ctx.globalAlpha = alpha;
      ctx.drawImage(img, x, 0, img.naturalWidth * sc, img.naturalHeight * sc);
      ctx.globalAlpha = 1;
    };
    if (mode === 'side') {
      drawChecker(ctx, 0, 0, cw, ch, W, ch, tile);
      drawChecker(ctx, cw + gap, 0, cw, ch, W, ch, tile);
      put(b, 0);
      put(a, cw + gap);
      return;
    }
    drawChecker(ctx, 0, 0, cw, ch, W, ch, tile);
    if (mode === 'onion') {
      put(a, 0);
      put(b, 0, 0.4);
      return;
    }
    put(a, 0);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, cw * split, ch);
    ctx.clip();
    drawChecker(ctx, 0, 0, cw, ch, W, ch, tile);
    put(b, 0);
    ctx.restore();
    ctx.fillStyle = '#fff';
    ctx.fillRect(Math.round(cw * split) - 1, 0, 2, ch);
  });
  if (!pair) return null;
  const slide = e => {
    if (mode !== 'slider') return;
    const r = canvasRef.current.getBoundingClientRect();
    setSplit(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
  };
  return html`<div class="stack compare">
    <div class="row">
      ${list.length > 1 &&
      html`<select value=${ki} aria-label="Part of the scope" onChange=${e => setKi(Number(e.target.value))}>
        ${list.map((p, i) => html`<option value=${i}>${p.key}</option>`)}
      </select>`}
      ${list.length === 1 && html`<span class="muted">${pair.key}</span>`}
      <span class="seg">
        ${[['slider', 'Slider', 'Drag across: before on the left, after on the right'], ['onion', 'Onion', 'Before laid faintly over after'], ['side', 'Side by side', 'Before, then after']].map(
          ([m, label, tip]) => html`<button class=${mode === m ? 'on' : ''} title=${tip} onClick=${() => setMode(m)}>${label}</button>`
        )}
      </span>
      <button onClick=${() => setPlaying(x => !x)}>${playing ? 'Pause' : 'Play'}</button>
      ${!playing && n > 1 && html`<input type="range" min="0" max=${n - 1} value=${frame} aria-label="Frame" onInput=${e => setFrame(Number(e.target.value))} />`}
      <span class="muted">frame ${frame + 1} of ${n}${imgs.before.length !== imgs.after.length ? ` (before ${imgs.before.length}, after ${imgs.after.length})` : ''}</span>
    </div>
    <canvas
      ref=${canvasRef}
      class=${`compare-canvas${mode === 'slider' ? ' sliding' : ''}`}
      onPointerDown=${e => ((dragRef.current = true), e.target.setPointerCapture(e.pointerId), slide(e))}
      onPointerMove=${e => dragRef.current && slide(e)}
      onPointerUp=${() => (dragRef.current = false)}
    ></canvas>
    ${mode === 'slider' && html`<div class="muted">Before on the left of the line, after on the right: drag across the frame.</div>`}
  </div>`;
}

/** The editable part of a task: what you ask for. Claude never rewrites it. */
function TaskForm({ initial, assets, others, onSave, saving, isNew, status }) {
  const [f, setF] = useState(initial);
  const asset = useApi(f.assetId ? `assets/${encodeURIComponent(f.assetId)}` : null);
  const options = useApi(f.kind === 'brief' ? 'briefs' : null);
  useEffect(() => setF(initial), [initial.rev]);
  const set = (k, v) => setF(prev => ({ ...prev, [k]: v }));
  const setScope = (k, v) => setF(prev => ({ ...prev, scope: { ...prev.scope, [k]: v } }));
  const a = asset.data?.asset;
  const anims = a ? Object.keys(a.animations).filter(n => !a.animations[n].derived) : [];
  const dirs = a?.directions ?? [];
  const sc = f.scope;
  const toggleDir = d => setScope('directions', sc.directions.includes(d) ? sc.directions.filter(x => x !== d) : [...sc.directions, d]);
  const body = () => {
    const scope = f.assetId
      ? {
          stage: sc.stage,
          ...(sc.animation ? { animation: sc.animation } : {}),
          ...(sc.directions.length ? { directions: sc.directions } : {}),
          ...(sc.from && sc.to ? { frames: [Number(sc.from), Number(sc.to)] } : sc.from ? { frames: [Number(sc.from), Number(sc.from)] } : {}),
        }
      : undefined;
    return {
      kind: f.kind,
      title: f.title.trim() || `${TASK_KINDS[f.kind]}${f.assetId ? `: ${f.assetId}` : ''}`,
      assetId: f.assetId || (isNew ? undefined : null),
      scope: scope ?? (isNew ? undefined : null),
      instructions: f.instructions,
      policy: isNew ? { mode: f.mode || undefined, maxUsd: f.maxUsd !== '' ? Number(f.maxUsd) : undefined } : { mode: f.mode || null, maxUsd: f.maxUsd !== '' ? Number(f.maxUsd) : null },
      dependsOn: f.dependsOn,
      ...(f.kind === 'brief' ? { brief: { animations: f.animations.filter(a => a.name) } } : isNew ? {} : { brief: null }),
    };
  };
  return html`<div class="card stack task-form">
    <div class="row">
      <label class="row" style="gap:6px">kind
        <select value=${f.kind} onChange=${e => set('kind', e.target.value)}>
          ${Object.entries(TASK_KINDS).map(([k, label]) => html`<option value=${k}>${k}: ${label}</option>`)}
        </select>
      </label>
      <label class="row" style="gap:6px">asset
        <select value=${f.assetId} onChange=${e => setF(prev => ({ ...prev, assetId: e.target.value, scope: { ...prev.scope, animation: '', directions: [] } }))}>
          <option value="">none</option>
          ${assets.map(x => html`<option value=${x.id}>${x.id}</option>`)}
        </select>
      </label>
    </div>
    <label class="stack" style="gap:4px">title
      <input type="text" value=${f.title} placeholder=${`${TASK_KINDS[f.kind]}${f.assetId ? `: ${f.assetId}` : ''}`} onInput=${e => set('title', e.target.value)} />
    </label>
    ${f.assetId &&
    html`<fieldset class="stack">
      <legend>Scope</legend>
      <div class="row">
        <span class="seg">
          ${['frames', 'raw'].map(st => html`<button class=${sc.stage === st ? 'on' : ''} onClick=${() => setScope('stage', st)}>${st === 'frames' ? 'normalised' : 'raw'}</button>`)}
        </span>
        <label class="row" style="gap:6px">animation
          <input type="text" list="task-anims" style="width:140px" value=${sc.animation} placeholder="every animation" onInput=${e => setScope('animation', e.target.value.trim())} />
          <datalist id="task-anims">${anims.map(n => html`<option value=${n} />`)}</datalist>
          ${sc.animation && a && !anims.includes(sc.animation) && html`<span class="muted">new</span>`}
        </label>
        <label class="row" style="gap:6px">frames
          <input type="number" min="1" style="width:64px" value=${sc.from} placeholder="from" aria-label="First frame" onInput=${e => setScope('from', e.target.value)} />–
          <input type="number" min="1" style="width:64px" value=${sc.to} placeholder="to" aria-label="Last frame" onInput=${e => setScope('to', e.target.value)} />
        </label>
      </div>
      <div class="row">
        <span class="muted">directions</span>
        ${dirs.map(
          d => html`<label class="row" style="gap:3px"><input type="checkbox" checked=${sc.directions.includes(d)} onChange=${() => toggleDir(d)} />${d}${a?.mirror?.[d] ? html`<span class="muted">⇋${a.mirror[d]}</span>` : ''}</label>`
        )}
        <span class="muted">${sc.directions.length ? '' : '(none ticked = every direction)'}</span>
      </div>
      ${f.kind === 'animate' && html`<p class="muted" style="margin:0">Type the new animation's name, and describe the motion in the instructions (frames, beats, fps).</p>`}
    </fieldset>`}
    ${f.kind === 'brief' &&
    html`<fieldset class="stack">
      <legend>Animations wanted</legend>
      <${BriefAnimations} value=${f.animations} motions=${options.data?.motions ?? []} onChange=${v => set('animations', v)} />
    </fieldset>`}
    <label class="stack" style="gap:4px">instructions
      <textarea rows="5" value=${f.instructions} placeholder="What to change and how it should look. Name frames and directions if it helps." onInput=${e => set('instructions', e.target.value)} />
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
    ${others.length > 0 &&
    html`<label class="row" style="gap:6px;align-items:flex-start">after
      <select multiple size=${Math.min(4, others.length)} aria-label="Depends on" onChange=${e => set('dependsOn', [...e.target.selectedOptions].map(o => o.value))}>
        ${others.map(t => html`<option value=${t.id} selected=${f.dependsOn.includes(t.id)}>${t.title} (${STATUS_LABEL[t.status]})</option>`)}
      </select>
      <span class="muted">tasks that must be finished first (Ctrl-click for more)</span>
    </label>`}
    <div class="row">
      ${isNew
        ? html`<button class="primary" disabled=${saving} onClick=${() => onSave(body(), 'queued')}>Queue it</button>
            <button disabled=${saving} onClick=${() => onSave(body(), 'draft')}>Save as draft</button>`
        : html`<button class="primary" disabled=${saving} onClick=${() => onSave(body())}>Save</button>
            ${status === 'draft' && html`<button disabled=${saving} onClick=${() => onSave(body(), 'queued')}>Save and queue</button>`}`}
    </div>
  </div>`;
}

/** A task's fields as the form edits them */
function formOf(t, query = {}) {
  const frame = query.frame ? String(query.frame) : '';
  return {
    rev: t?.rev ?? -1,
    kind: t?.kind ?? query.kind ?? 'edit',
    title: t?.title ?? '',
    assetId: t?.assetId ?? query.asset ?? '',
    instructions: t?.instructions ?? '',
    mode: t?.policy?.mode ?? '',
    maxUsd: t?.policy?.maxUsd ?? '',
    dependsOn: t?.dependsOn ?? [],
    animations: t?.brief?.animations ?? [],
    scope: {
      stage: t?.scope?.stage ?? query.stage ?? 'frames',
      animation: t?.scope?.animation ?? query.anim ?? '',
      directions: t?.scope?.directions ?? (query.dir ? [query.dir] : []),
      from: t?.scope?.frames?.[0] ?? frame,
      to: t?.scope?.frames?.[1] ?? frame,
    },
  };
}

function FramePair({ pair, pixel }) {
  return html`<div class="pair">
    <div class="muted">${pair.key}</div>
    ${pair.before.length > 0 && html`<div class="row strip-mini"><span class="muted lbl">before</span>${pair.before.map(src => html`<img class=${`checker${pixel ? ' pix' : ''}`} src=${src} alt="" />`)}</div>`}
    <div class="row strip-mini"><span class="muted lbl">${pair.before.length ? 'after' : 'now'}</span>${pair.now.map(src => html`<img class=${`checker${pixel ? ' pix' : ''}`} src=${src} alt="" />`)}</div>
  </div>`;
}

function TaskPage({ id, onChange }) {
  const isNew = id === 'new';
  const query = useMemo(() => hashQuery(), []);
  const task = useApi(isNew ? null : `tasks/${id}`, { interval: 4000 });
  const assets = useApi('assets');
  const open = useApi('tasks?status=draft,queued,claimed,review,blocked');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState();
  const [error, setError] = useState();
  const [reply, setReply] = useState('');
  const v = task.data;
  const t = v?.task;
  const initial = useMemo(() => formOf(t, isNew ? query : {}), [t?.rev, isNew]);
  const editable = isNew || ['draft', 'queued', 'blocked'].includes(t?.status);
  const others = (open.data ?? []).filter(x => x.id !== id);
  const pixel = (assets.data ?? []).find(a => a.id === t?.assetId)?.pixel;
  const qa = useApi(t?.status === 'review' && t.assetId ? `assets/${encodeURIComponent(t.assetId)}/qa` : null);
  const [seen, setSeen] = useState();

  const act = async (label, fn) => {
    setSaving(true);
    setError(undefined);
    setMessage(undefined);
    try {
      const r = await fn();
      setMessage(label);
      await task.reload();
      onChange?.();
      return r;
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  const save = (body, status) =>
    act(status === 'queued' ? 'Queued for Claude.' : 'Saved.', async () => {
      if (isNew) {
        const created = await api('tasks', { method: 'POST', body: { ...body, status } });
        location.hash = `#/task/${created.id}`;
        return created;
      }
      const saved = await api(`tasks/${id}`, { method: 'PATCH', body: { ...body, rev: t.rev } });
      if (status === 'queued') await api(`tasks/${id}/queue`, { method: 'POST', body: { rev: saved.rev } });
    });
  const post = (sub, label, extra = {}) => act(label, () => api(`tasks/${id}/${sub}`, { method: 'POST', body: { rev: t.rev, ...extra } }));
  const upload = async e => {
    const files = [...e.target.files];
    e.target.value = '';
    for (const file of files) {
      const data = await readDataUrl(file);
      const latest = await api(`tasks/${id}`);
      await act(`Added ${file.name}.`, () => api(`tasks/${id}/refs`, { method: 'POST', body: { name: file.name, data, rev: latest.rev } }));
    }
  };
  const removeRef = file => act('Removed.', () => api(`tasks/${id}`, { method: 'PATCH', body: { references: t.attachments.references.filter(r => r !== file), rev: t.rev } }));

  if (!isNew && task.error && !v) return html`<p class="error-box">${task.error}</p>`;
  if (!isNew && !v) return html`<p class="muted">Loading…</p>`;
  const lastQuestion = t?.status === 'blocked' ? [...t.thread].reverse().find(m => m.kind === 'question' || m.kind === 'plan') : undefined;

  return html`
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <div class="row">
        <a class="back" href="#/queue" title="Back to the queue" aria-label="Back to the queue">‹</a>
        <h1 style="margin:0">${isNew ? 'New task' : t.title}</h1>
      </div>
      ${!isNew && html`<div class="row">
        ${t.assetId && html`<a href=${`#/asset/${encodeURIComponent(t.assetId)}`}>${t.assetId}</a>`}
        <span class=${`pill ${t.status}`}>${t.status === 'claimed' && !v.claimLive ? 'stalled' : STATUS_LABEL[t.status]}</span>
      </div>`}
    </div>
    ${!isNew &&
    html`<p class="muted" style="margin-top:0">
      ${t.kind} · ${v.mode} · estimate ${v.estimate.text}${v.estimate.basis !== 'free' ? html` <span title=${v.estimate.note}>(?)</span>` : ''} · by ${t.createdBy} ${fmtTime(t.createdAt)}
      ${t.fromRequest && html` · from <a href=${`#/request/${t.fromRequest}`}>a review</a>`}
    </p>`}
    ${t?.status === 'claimed' &&
    html`<p class="notice">${v.claimLive ? `Claude is working on this (since ${fmtTime(t.claim.at)}).` : 'The session that claimed this has stopped. The next run takes it over.'}</p>`}
    ${lastQuestion && html`<div class="notice ask"><strong>${lastQuestion.kind === 'plan' ? 'Claude’s plan, waiting for your go-ahead' : 'Claude asks'}:</strong> ${lastQuestion.text}</div>`}
    ${message && html`<p class="muted">${message}</p>`}
    ${error && html`<p class="error-box">${error}</p>`}
    <div class="task-layout">
      <div class="stack">
        ${editable
          ? html`<${TaskForm} initial=${initial} assets=${assets.data ?? []} others=${others} onSave=${save} saving=${saving} isNew=${isNew} status=${t?.status} />`
          : html`<div class="card stack">
              <h2>What you asked</h2>
              ${t.scope && html`<div class="muted">${t.scope.stage} · ${t.scope.animation ?? 'every animation'} · ${t.scope.directions?.join(', ') ?? 'every direction'}${t.scope.frames ? ` · frames ${t.scope.frames[0]}–${t.scope.frames[1]}` : ''}</div>`}
              <p class="pre">${t.instructions || html`<span class="muted">No instructions.</span>`}</p>
              ${t.brief?.animations.length > 0 &&
              html`<ul class="brief-list">${t.brief.animations.map(a => html`<li><strong>${a.name}</strong> ${[a.frames && `${a.frames} frames`, a.fps && `${a.fps} fps`, a.motion && `from the ${a.motion} motion`, a.beats].filter(Boolean).join(' · ')}</li>`)}</ul>`}
            </div>`}
        ${!isNew &&
        (t.annotations.length > 0 || t.attachments.mask || t.attachments.paintover || (t.assetId && editable && t.kind !== 'brief')) &&
        html`<div class="card stack">
          <div class="row" style="justify-content:space-between">
            <h2 style="margin:0">Markup</h2>
            ${t.assetId && (editable || t.status === 'review') && html`<a class="button" href=${`#/asset/${encodeURIComponent(t.assetId)}?task=${t.id}`} title="Pins, boxes, arrows, a mask and a paint-over, on the asset viewer">${t.annotations.length || t.attachments.mask || t.attachments.paintover ? 'Edit on the asset' : 'Mark up on the asset'}</a>`}
          </div>
          ${!t.annotations.length && !t.attachments.mask && !t.attachments.paintover && html`<p class="muted" style="margin:0">None yet. Point at what you mean on the frames: pins, boxes and arrows with notes, a mask of what may change, or rough paint of what you want.</p>`}
          ${t.annotations.length > 0 &&
          html`<ol class="marks read">${t.annotations.map(a => html`<li><span class="mark-id">${a.id}</span><span>${a.note || html`<span class="muted">(no note)</span>`} <span class="muted">${a.type} · ${t.scope?.stage ?? 'frames'} ${a.at}</span></span></li>`)}</ol>`}
          ${(v.files.mask || v.files.paintover) &&
          html`<div class="row">
            ${v.files.mask && html`<figure class="ref"><img class="checker" src=${v.files.mask} alt="mask" /><figcaption class="muted">mask · raw ${t.attachments.maskAt ?? ''}</figcaption></figure>`}
            ${v.files.paintover && html`<figure class="ref"><img class="checker" src=${v.files.paintover} alt="paint-over" /><figcaption class="muted">paint-over · raw ${t.attachments.paintoverAt ?? ''}</figcaption></figure>`}
          </div>`}
          <div class="row">
            <button onClick=${async () => setSeen(await api(`tasks/${id}/preview`).catch(e => ({ images: [], missing: [e.message] })))}>${seen ? 'Refresh' : 'Preview'} what Claude sees</button>
            ${seen && html`<button class="link" onClick=${() => setSeen(undefined)}>hide</button>`}
          </div>
          ${seen &&
          html`<div class="stack seen">
            ${seen.images.map(i => html`<figure><img class="checker" src=${i.url} alt=${i.label} /><figcaption class="muted">${i.label}</figcaption></figure>`)}
            ${seen.missing.length > 0 && html`<p class="warn-text">Missing: ${seen.missing.join('; ')}</p>`}
            ${!seen.images.length && !seen.missing.length && html`<p class="muted">No pictures: Claude reads only the words.</p>`}
          </div>`}
        </div>`}
        ${!isNew && t.result &&
        html`<div class="card stack">
          <h2>Claude’s result</h2>
          <p class="pre">${t.result.summary}</p>
          <div class="muted">
            Spent ${t.result.usd != null ? fmtUsd(t.result.usd) : unitsText(t.result.units)} · ${fmtTime(t.result.at)}
            ${t.baseline && Object.keys(t.baseline).length > 0 && html` · baseline ${Object.entries(t.baseline).map(([k, g]) => `${k} ← ${g}`).join(', ')}`}
          </div>
          ${v.requests.length > 0 &&
          html`<div>${v.requests.map(r => html`<div><a href=${`#/request/${r.id}`}>${r.title}</a> <span class=${`pill ${r.status}`}>${r.status}</span></div>`)}</div>`}
          ${t.result.reverted &&
          html`<div class="notice">Rejected ${fmtTime(t.result.reverted.at)}: ${t.result.reverted.restored.length ? `put back ${t.result.reverted.restored.join(', ')}` : 'nothing to put back'}.${t.result.reverted.warnings.map(w => html`<div class="muted">${w}</div>`)}</div>`}
          ${t.status === 'review' &&
          html`<div class="stack">
            <div class="row">
              <button class="primary" disabled=${saving} onClick=${() => post('accept', 'Accepted.')}>Accept</button>
              <button disabled=${saving || !reply.trim()} title=${reply.trim() ? '' : 'Write what still needs changing below'} onClick=${() => post('reopen', 'Reopened: back in the queue.', { text: reply }).then(() => setReply(''))}>
                Reopen with note
              </button>
              ${t.assetId && html`<a class="button" href=${`#/asset/${encodeURIComponent(t.assetId)}?task=${t.id}`} title="Mark what's still wrong on the frames, then reopen">Reopen with markup</a>`}
              <button
                class="danger"
                disabled=${saving}
                title=${Object.keys(t.baseline ?? {}).length ? `Put back ${Object.keys(t.baseline).join(', ')} as they were, and close the task` : 'Close the task (there is no earlier generation to put back)'}
                onClick=${() => {
                  const parts = Object.keys(t.baseline ?? {});
                  if (!confirm(parts.length ? `Reject: put ${parts.join(', ')} back as they were when Claude started, and close the task?` : 'Reject: close the task? There is no earlier generation to put back.')) return;
                  act('Rejected.', async () => {
                    const r = await api(`tasks/${id}/reject`, { method: 'POST', body: { rev: t.rev, text: reply || undefined } });
                    setReply('');
                    if (r.warnings.length) setTimeout(() => setMessage(`Rejected. ${r.warnings.join(' ')}`));
                    return r;
                  });
                }}
              >
                Reject
              </button>
            </div>
          </div>`}
        </div>`}
        ${!isNew && v.frames.length > 0 &&
        html`<div class="card stack">
          <h2>${v.frames.some(p => p.before.length) ? 'Before and after' : 'Frames in scope'}</h2>
          ${v.frames.some(p => p.before.length && p.now.length) && html`<${CompareViewer} pairs=${v.frames} pixel=${pixel} />`}
          ${v.frames.slice(0, 8).map(p => html`<${FramePair} pair=${p} pixel=${pixel} />`)}
          ${v.frames.length > 8 && html`<div class="muted">and ${v.frames.length - 8} more</div>`}
          ${qa.data &&
          html`<div>
            <div class="row"><strong>QA now</strong><span class=${`pill ${qa.data.status}`} title="for the whole asset">${qa.data.status}</span></div>
            ${(() => {
              // the issues about the task's own animation (all of them when it covers every animation)
              const anim = t.scope?.animation;
              const issues = anim ? qa.data.issues.filter(i => i.where === anim || i.where.startsWith(`${anim}/`)) : qa.data.issues;
              const others = qa.data.issues.length - issues.length;
              return html`<ul class="issues">${issues.map(i => html`<li class=${i.level}>${i.where}: ${i.message}</li>`)}</ul>
                ${!issues.length && html`<p class="muted" style="margin:0">No issues${anim ? ` in ${anim}` : ''}.</p>`}
                ${others > 0 && html`<p class="muted" style="margin:0">${others} more about other animations: Run QA on the asset page.</p>`}`;
            })()}
          </div>`}
        </div>`}
      </div>
      ${!isNew &&
      html`<div class="stack">
        <div class="card stack">
          <h2>References</h2>
          ${!v.files.references.length && html`<p class="muted" style="margin:0">None. Drop in a concept, an earlier design or a screenshot.</p>`}
          <div class="row">
            ${v.files.references.map(
              r => html`<figure class="ref">
                ${r.url ? html`<a href=${r.url} target="_blank"><img class="checker" src=${r.url} alt=${r.file} /></a>` : html`<span class="muted">missing</span>`}
                <figcaption class="muted">${r.file.replace(/^refs\//, '')} ${editable && html`<a href="javascript:void 0" onClick=${() => removeRef(r.file)}>remove</a>`}</figcaption>
              </figure>`
            )}
          </div>
          ${editable && html`<label class="row" style="gap:6px">add <input type="file" accept="image/png,image/jpeg,image/webp" multiple onChange=${upload} /></label>`}
          ${v.files.styleReferences?.length > 0 &&
          html`<div class="stack" style="gap:4px">
            <div class="muted">Style references (art/style/)</div>
            <div class="row">
              ${v.files.styleReferences.map(r => html`<figure class="ref">${r.url ? html`<a href=${r.url} target="_blank"><img class="checker" src=${r.url} alt=${r.file} /></a>` : html`<span class="muted">missing</span>`}<figcaption class="muted">${r.file}</figcaption></figure>`)}
            </div>
          </div>`}
        </div>
        <div class="card stack">
          <h2>Thread</h2>
          ${!t.thread.length && html`<p class="muted" style="margin:0">Nothing yet. Claude writes here: questions, plans, what it did.</p>`}
          <ol class="thread">
            ${t.thread.map(
              m => html`<li class=${`from-${m.from} kind-${m.kind}`}>
                <div class="muted">${m.from === 'you' ? 'You' : 'Claude'}${m.kind !== 'note' ? ` · ${m.kind}` : ''} · ${fmtTime(m.at)}</div>
                <div class="pre">${m.text}</div>
              </li>`
            )}
          </ol>
          <textarea rows="3" value=${reply} onInput=${e => setReply(e.target.value)} placeholder=${t.status === 'blocked' ? 'Your answer (queues the task again)' : t.status === 'review' ? 'What still needs changing (for Reopen), or a note' : 'A note for Claude'} />
          <div class="row">
            ${t.status === 'blocked'
              ? html`<button class="primary" disabled=${saving || !reply.trim()} onClick=${() => post('answer', 'Answered: back in the queue.', { text: reply }).then(() => setReply(''))}>Answer and queue</button>`
              : html`<button disabled=${saving || !reply.trim()} onClick=${() => post('note', 'Noted.', { text: reply }).then(() => setReply(''))}>Add note</button>`}
          </div>
        </div>
        ${v.history.length > 0 &&
        html`<div class="card stack">
          <h2>Done for this task</h2>
          <table>
            ${v.history.map(
              e => html`<tr>
                <td class="nowrap muted">${fmtTime(e.time)}</td>
                <td>${e.op}${e.provider ? ` (${e.provider})` : ''}</td>
                <td class="mono"><a href=${`#/history/${encodeURIComponent(t.assetId ?? '')}`}>${e.id}</a></td>
              </tr>`
            )}
          </table>
        </div>`}
        <div class="card stack">
          <div class="row">
            ${t.status === 'draft' && html`<button class="primary" disabled=${saving} onClick=${() => post('queue', 'Queued for Claude.')}>Queue it</button>`}
            ${!['done', 'cancelled'].includes(t.status) && html`<button class="danger" disabled=${saving} onClick=${() => post('cancel', 'Cancelled.')}>Cancel task</button>`}
          </div>
          <div class="muted mono">${t.id} · rev ${t.rev} · art/tasks/${t.id}/</div>
        </div>
      </div>`}
    </div>
  `;
}

// -----------------------------------------------------------------------------
// Requests
// -----------------------------------------------------------------------------

function RequestPage({ id, onDone }) {
  const req = useApi(`requests/${id}`);
  if (req.error) return html`<p class="error-box">${req.error}</p>`;
  const r = req.data;
  if (!r) return html`<p class="muted">Loading…</p>`;
  const finished = r.status !== 'pending';
  return html`
    <div class="row" style="justify-content:space-between">
      <h1>${r.title}</h1>
      <span class=${`pill ${r.status}`}>${r.status}</span>
    </div>
    ${r.payload?.focus && html`<p>${r.payload.focus}</p>`}
    ${finished &&
    html`<div class="notice" style="margin-bottom:16px">
      ${r.status === 'done' ? 'Submitted — Claude will pick this up with job_wait.' : 'This request was cancelled.'}
      ${r.result && html`<pre style="margin:8px 0 0;font-size:12px">${JSON.stringify(r.result, null, 2)}</pre>`}
    </div>`}
    ${r.kind === 'pick'
      ? html`<${Gallery} req=${r} disabled=${finished} onSubmitted=${() => (req.reload(), onDone?.())} />`
      : r.kind === 'mask'
        ? html`<${MaskPainter} req=${r} disabled=${finished} onSubmitted=${() => (req.reload(), onDone?.())} />`
        : r.kind === 'pose'
          ? html`<${PoseRequest} req=${r} disabled=${finished} onSubmitted=${() => (req.reload(), onDone?.())} />`
          : r.kind === 'model'
            ? html`<${ModelPage} assetId=${r.assetId} request=${r} onSubmitted=${() => (req.reload(), onDone?.())} />`
          : r.kind === 'annotate' || r.kind === 'look'
            ? html`<${AssetEditor}
                assetId=${r.assetId}
                target=${{ request: r }}
                initial=${{ stage: r.payload.stage, anim: r.payload.animation, dir: r.payload.direction, frame: r.payload.frame }}
                onReviewed=${() => (req.reload(), onDone?.())}
              />`
            : html`<${AssetEditor} assetId=${r.assetId} review=${finished ? undefined : r} onReviewed=${() => (req.reload(), onDone?.())} />`}
  `;
}

function Gallery({ req, disabled, onSubmitted }) {
  const [sel, setSel] = useState(req.result?.index ?? null);
  const [note, setNote] = useState('');
  const [error, setError] = useState();
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await api(`requests/${req.id}`, { method: 'POST', body: { index: sel, note: note || undefined } });
      onSubmitted();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const t = req.payload.target ?? {};
  return html`
    <p class="muted">
      Goes to <strong>${t.animation ?? 'stand'} / ${t.direction ?? '—'}</strong>${t.provider ? ` · from ${t.provider}` : ''}. Click a candidate (or press
      1–${req.candidates.length}).
    </p>
    <${CandidateGrid} images=${req.candidates} selected=${sel} onSelect=${setSel} disabled=${disabled} />
    ${!disabled &&
    html`<div class="card stack" style="margin-top:16px">
      <label>Note for Claude (optional)<textarea value=${note} onInput=${e => setNote(e.target.value)} placeholder="e.g. good silhouette, but make the shield bigger" /></label>
      <div class="row">
        <button class="primary" disabled=${!sel || busy} onClick=${submit}>Use candidate ${sel ?? ''}</button>
        <button class="danger" disabled=${busy} onClick=${async () => (await api(`requests/${req.id}/cancel`, { method: 'POST', body: {} }), onSubmitted())}>
          None of these
        </button>
      </div>
      ${error && html`<p class="error-box">${error}</p>`}
    </div>`}
  `;
}

// -----------------------------------------------------------------------------
// Mask painter: paint the area of a frame that edit_image may change
// -----------------------------------------------------------------------------

const MASK_COLOUR = '#ff2d6f';

/** A canvas at a frame's own resolution, for a mask or a paint-over */
function makeLayer(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Paint (or erase) one round dab. `hard` paints whole pixels, so pixel-art paint stays crisp. */
function dab(ctx, x, y, size, colour, { erase = false, hard = false } = {}) {
  ctx.save();
  ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  ctx.fillStyle = colour;
  if (hard) {
    const r = size / 2;
    const fx = Math.floor(x);
    const fy = Math.floor(y);
    if (size <= 1.5) ctx.fillRect(fx, fy, 1, 1);
    else
      for (let py = Math.floor(y - r); py < Math.ceil(y + r); py++)
        for (let px = Math.floor(x - r); px < Math.ceil(x + r); px++) {
          const dx = px + 0.5 - x;
          const dy = py + 0.5 - y;
          if (dx * dx + dy * dy <= r * r) ctx.fillRect(px, py, 1, 1);
        }
  } else {
    ctx.beginPath();
    ctx.arc(x, y, size / 2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** Dabs along the line from a to b (a single dab when they're the same point) */
function strokeLayer(canvas, a, b, size, colour, opts) {
  const ctx = canvas.getContext('2d');
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / Math.max(0.5, size / 4)));
  for (let i = 1; i <= steps; i++) dab(ctx, a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps, size, colour, opts);
}

/** Mask shortcuts: 'sprite' (every visible pixel of the frame), 'invert', 'all' or 'clear' */
function fillMask(canvas, mode, sprite) {
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d');
  if (mode === 'clear') return ctx.clearRect(0, 0, width, height);
  if (mode === 'all') {
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = MASK_COLOUR;
    return ctx.fillRect(0, 0, width, height);
  }
  const data = ctx.getImageData(0, 0, width, height);
  let px;
  if (mode === 'sprite') {
    const t = makeLayer(width, height).getContext('2d');
    t.drawImage(sprite, 0, 0);
    px = t.getImageData(0, 0, width, height).data;
  }
  for (let i = 0; i < data.data.length; i += 4) {
    const on = mode === 'invert' ? data.data[i + 3] <= 127 : data.data[i + 3] > 127 || px[i + 3] > 8;
    data.data[i] = 255;
    data.data[i + 1] = 45;
    data.data[i + 2] = 111;
    data.data[i + 3] = on ? 255 : 0;
  }
  ctx.putImageData(data, 0, 0);
}

/** Whether anything is painted on a layer */
function layerEmpty(canvas) {
  const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 8) return false;
  return true;
}

/** A painted mask layer as the server wants it: opaque, white = change, black = keep */
function maskDataUrl(canvas) {
  const { width, height } = canvas;
  const src = canvas.getContext('2d').getImageData(0, 0, width, height);
  const out = makeLayer(width, height);
  const o = out.getContext('2d');
  const data = o.createImageData(width, height);
  for (let i = 0; i < src.data.length; i += 4) {
    const v = src.data[i + 3] > 127 ? 255 : 0;
    data.data[i] = data.data[i + 1] = data.data[i + 2] = v;
    data.data[i + 3] = 255;
  }
  o.putImageData(data, 0, 0);
  return out.toDataURL('image/png');
}

/** A saved black/white mask drawn back as a tinted layer (into `canvas`, or a new one) */
async function loadMaskLayer(url, width, height, canvas = makeLayer(width, height)) {
  const [m] = await loadImages([url]);
  if (!m) return canvas;
  const t = makeLayer(width, height).getContext('2d');
  t.drawImage(m, 0, 0);
  const data = t.getImageData(0, 0, width, height);
  for (let i = 0; i < data.data.length; i += 4) {
    const on = data.data[i] > 127;
    data.data[i] = 255;
    data.data[i + 1] = 45;
    data.data[i + 2] = 111;
    data.data[i + 3] = on ? 255 : 0;
  }
  canvas.getContext('2d').putImageData(data, 0, 0);
  return canvas;
}

/** A saved paint-over drawn back into a layer */
async function loadPaintLayer(url, width, height) {
  const canvas = makeLayer(width, height);
  const [p] = await loadImages([url]);
  if (p) canvas.getContext('2d').drawImage(p, 0, 0);
  return canvas;
}

function MaskPainter({ req, disabled, onSubmitted }) {
  const { width, height, animation, direction, frame } = req.payload;
  const maskRef = useRef();
  const [img, setImg] = useState();
  const [brush, setBrush] = useState(Math.max(2, Math.round(Math.max(width, height) / 12)));
  const [erase, setErase] = useState(false);
  const [opacity, setOpacity] = useState(0.55);
  const [zoom, setZoom] = useState(() => Math.max(1, Math.min(12, Math.floor(640 / Math.max(width, height)))));
  const [note, setNote] = useState('');
  const [error, setError] = useState();
  const [busy, setBusy] = useState(false);
  const last = useRef();

  useEffect(() => {
    loadImages([req.image]).then(([i]) => setImg(i));
  }, [req.image]);

  // a finished request shows the saved mask
  useEffect(() => {
    if (req.mask && maskRef.current) loadMaskLayer(req.mask, width, height, maskRef.current);
  }, [req.mask]);

  const toPixel = e => {
    const rect = maskRef.current.getBoundingClientRect();
    return { x: ((e.clientX - rect.left) / rect.width) * width, y: ((e.clientY - rect.top) / rect.height) * height };
  };

  const paint = e => {
    if (disabled || !(e.buttons & 1)) return;
    const p = toPixel(e);
    strokeLayer(maskRef.current, last.current ?? p, p, brush, MASK_COLOUR, { erase: erase || e.altKey });
    last.current = p;
  };

  const fill = mode => fillMask(maskRef.current, mode, img);

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await api(`requests/${req.id}`, { method: 'POST', body: { mask: maskDataUrl(maskRef.current), note: note || undefined } });
      onSubmitted();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const w = width * zoom;
  const h = height * zoom;
  return html`
    <p class="muted">
      ${animation} / ${direction}${frame > 1 ? ` · frame ${frame}` : ''} · ${width}×${height}. Paint over what may change; everything else is
      kept.${!disabled && ' Hold Alt to erase.'}
    </p>
    <div class="editor">
      <div class="card stage">
        <div class="maskwrap checker" style=${`width:${w}px;height:${h}px`}>
          ${img && html`<img class="pix" src=${req.image} width=${w} height=${h} alt="frame" />`}
          <canvas
            ref=${maskRef}
            width=${width}
            height=${height}
            style=${`width:${w}px;height:${h}px;opacity:${opacity}`}
            onPointerDown=${e => (e.target.setPointerCapture(e.pointerId), (last.current = undefined), paint(e))}
            onPointerMove=${paint}
            onPointerUp=${() => (last.current = undefined)}
          />
        </div>
      </div>
      <div class="stack">
        ${!disabled &&
        html`<div class="card stack">
          <div class="seg">
            <button class=${!erase ? 'on' : ''} onClick=${() => setErase(false)}>Paint</button>
            <button class=${erase ? 'on' : ''} onClick=${() => setErase(true)}>Erase</button>
          </div>
          <label>Brush ${brush}px<input type="range" min="1" max=${Math.max(8, Math.round(Math.max(width, height) / 3))} value=${brush} onInput=${e => setBrush(Number(e.target.value))} /></label>
          <div class="row">
            <button onClick=${() => fill('sprite')} disabled=${!img}>Whole sprite</button>
            <button onClick=${() => fill('invert')}>Invert</button>
            <button onClick=${() => fill('all')}>All</button>
            <button onClick=${() => fill('clear')}>Clear</button>
          </div>
        </div>`}
        <div class="card stack">
          <label>Zoom ${zoom}×<input type="range" min="1" max="16" value=${zoom} onInput=${e => setZoom(Number(e.target.value))} /></label>
          <label>Overlay<input type="range" min="0.1" max="1" step="0.05" value=${opacity} onInput=${e => setOpacity(Number(e.target.value))} /></label>
        </div>
        ${!disabled &&
        html`<div class="card stack">
          <label>Note for Claude (optional)<textarea value=${note} onInput=${e => setNote(e.target.value)} placeholder="e.g. replace the sword with an axe" /></label>
          <div class="row">
            <button class="primary" disabled=${busy} onClick=${submit}>Use this mask</button>
            <button class="danger" disabled=${busy} onClick=${async () => (await api(`requests/${req.id}/cancel`, { method: 'POST', body: {} }), onSubmitted())}>Cancel</button>
          </div>
          ${error && html`<p class="error-box">${error}</p>`}
        </div>`}
      </div>
    </div>
  `;
}

// -----------------------------------------------------------------------------
// Skeleton editor: drag a character's joints on each direction's still
// -----------------------------------------------------------------------------

/** Left is blue and right orange, as on Atelier's skeleton sheets */
const SIDES = { LEFT: '#2f8fff', RIGHT: '#ff7a2f', CENTRE: '#2fbf71' };
const jointColour = label => SIDES[label.split(' ')[0]] ?? SIDES.CENTRE;

function poseSegments(joints) {
  const out = [];
  const add = (a, b, colour) => a && b && out.push({ a, b, colour });
  for (const side of ['LEFT', 'RIGHT']) {
    const at = name => joints[`${side} ${name}`];
    add(joints.NECK, at('SHOULDER'), SIDES[side]);
    add(at('SHOULDER'), at('ELBOW'), SIDES[side]);
    add(at('ELBOW'), at('ARM'), SIDES[side]);
    add(at('HIP'), at('KNEE'), SIDES[side]);
    add(at('KNEE'), at('LEG'), SIDES[side]);
  }
  const [l, r] = [joints['LEFT HIP'], joints['RIGHT HIP']];
  if (l && r) {
    add(joints.NECK, { x: (l.x + r.x) / 2, y: (l.y + r.y) / 2 }, SIDES.CENTRE);
    add(l, r, SIDES.CENTRE);
  }
  add(joints.NECK, joints.NOSE, SIDES.CENTRE);
  return out;
}

/** Every left joint moved to where its right joint is, and back: the mistake an estimate of a turned figure can make */
function swapSides(joints) {
  const other = label => label.replace(/^(LEFT|RIGHT)/, s => (s === 'LEFT' ? 'RIGHT' : 'LEFT'));
  return Object.fromEntries(Object.entries(joints).map(([label, j]) => [label, joints[other(label)] ?? j]));
}

const samePose = (a, b) => Object.keys(a).every(k => Math.abs(a[k].x - b[k].x) < 0.01 && Math.abs(a[k].y - b[k].y) < 0.01);

/** A pose request: the skeleton editor, answering Claude */
function PoseRequest({ req, disabled, onSubmitted }) {
  return html`<${PoseEditor}
    starts=${req.payload.poses}
    stills=${req.stills}
    motions=${req.motions}
    initialMotion=${req.payload.motion}
    disabled=${disabled}
    preview=${body => api(`requests/${req.id}/preview`, { method: 'POST', body })}
    save=${async body => (await api(`requests/${req.id}`, { method: 'POST', body }), onSubmitted())}
    cancel=${async () => (await api(`requests/${req.id}/cancel`, { method: 'POST', body: {} }), onSubmitted())}
  />`;
}

/**
 * Drag a character's joints on each direction's still and try a motion on them. `preview(body)` plays a
 * motion on unsaved joints (on the server, which has the retargeting), `save({ poses, note })` saves.
 * `draft` is an unsaved motion to play instead of the saved one of that name; `onView({ dir, joints })`
 * follows the direction and joints on screen.
 */
function PoseEditor({ starts, stills, motions, initialMotion, disabled, preview: runPreview, save, cancel, saveLabel = 'Save poses', draft, onView, notePlaceholder }) {
  const directions = Object.keys(starts);
  const [poses, setPoses] = useState(() => Object.fromEntries(directions.map(d => [d, starts[d].joints])));
  const [dir, setDir] = useState(directions[0]);
  const [selected, setSelected] = useState();
  const [zoom, setZoom] = useState(() => Math.max(2, Math.min(12, Math.floor(640 / Math.max(starts[directions[0]].size.width, starts[directions[0]].size.height)))));
  const [motion, setMotion] = useState(initialMotion ?? motions.find(m => /walk/.test(m)) ?? motions[0]);
  const [preview, setPreview] = useState();
  const [frame, setFrame] = useState(0);
  const [note, setNote] = useState('');
  const [error, setError] = useState();
  const [busy, setBusy] = useState(false);
  const drag = useRef();
  const svg = useRef();
  const { width, height } = starts[dir].size;
  const joints = poses[dir];
  useEffect(() => onView?.({ dir, joints, poses }), [dir, joints]);
  // an edited motion plays as it is now
  const playing = draft && draft.name === motion ? draft.motion : undefined;
  useEffect(() => setPreview(undefined), [playing]);

  const setJoints = next => {
    setPreview(undefined);
    setPoses(p => ({ ...p, [dir]: typeof next === 'function' ? next(p[dir]) : next }));
  };

  const toPixel = e => {
    const rect = svg.current.getBoundingClientRect();
    const clamp = (v, max) => Math.round(Math.min(max, Math.max(0, v)) * 10) / 10;
    return { x: clamp(((e.clientX - rect.left) / rect.width) * width, width - 1), y: clamp(((e.clientY - rect.top) / rect.height) * height, height - 1) };
  };

  const move = (label, by) => setJoints(j => ({ ...j, [label]: { ...j[label], ...by(j[label]) } }));

  // arrow keys nudge the selected joint a pixel
  useEffect(() => {
    if (disabled || !selected) return;
    const steps = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const onKey = e => {
      const step = steps[e.key];
      if (!step || e.target.tagName === 'TEXTAREA') return;
      e.preventDefault();
      move(selected, j => ({ x: j.x + step[0], y: j.y + step[1] }));
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [disabled, selected, dir]);

  useEffect(() => {
    if (!preview) return;
    const t = setInterval(() => setFrame(f => (f + 1) % preview.frames.length), 1000 / preview.fps);
    return () => clearInterval(t);
  }, [preview]);

  const play = async () => {
    setError(undefined);
    try {
      setFrame(0);
      setPreview(await runPreview({ direction: dir, joints, motion, ...(playing ? { draft: playing } : {}) }));
    } catch (e) {
      setError(e.message);
    }
  };

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await save({ poses, note: note || undefined });
      setNote('');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const shown = preview ? preview.frames[frame] : joints;
  const edited = directions.filter(d => !samePose(poses[d], starts[d].joints));
  const r = 5 / zoom;
  const w = width * zoom;
  const h = height * zoom;
  return html`
    <p class="muted">
      Drag each joint onto the body: blue is the character's left, orange its right. ${!disabled && 'Click a joint and use the arrow keys to nudge it a pixel.'}
    </p>
    <div class="editor">
      <div class="card stage">
        <div class="maskwrap checker" style=${`width:${w}px;height:${h}px`}>
          <img class="pix" src=${stills[dir]} width=${w} height=${h} alt=${`${dir} still`} />
          <svg
            ref=${svg}
            class="pose"
            viewBox=${`0 0 ${width} ${height}`}
            width=${w}
            height=${h}
            onPointerMove=${e => drag.current && move(drag.current, () => toPixel(e))}
            onPointerUp=${() => (drag.current = undefined)}
          >
            ${poseSegments(shown).map(s => html`<line x1=${s.a.x} y1=${s.a.y} x2=${s.b.x} y2=${s.b.y} stroke=${s.colour} stroke-width=${2 / zoom} stroke-linecap="round" />`)}
            ${Object.entries(shown).map(
              ([label, j]) => html`<circle
                data-joint=${label}
                cx=${j.x}
                cy=${j.y}
                r=${label === selected ? r * 1.5 : r}
                fill=${jointColour(label)}
                stroke=${label === selected ? '#fff' : 'none'}
                stroke-width=${1 / zoom}
                onPointerDown=${e => {
                  if (disabled || preview) return;
                  e.target.ownerSVGElement.setPointerCapture(e.pointerId);
                  drag.current = label;
                  setSelected(label);
                }}
              ><title>${label}</title></circle>`
            )}
          </svg>
        </div>
      </div>
      <div class="stack">
        <div class="card stack">
          <div class="seg">
            ${directions.map(d => html`<button class=${d === dir ? 'on' : ''} onClick=${() => (setDir(d), setPreview(undefined), setSelected(undefined))}>${d}${edited.includes(d) ? ' •' : ''}</button>`)}
          </div>
          <div class="muted">
            ${starts[dir].animation} · ${width}×${height} · ${starts[dir].source === 'new' ? 'a typical body, not read from the sprite' : `from ${starts[dir].source}`}
          </div>
          <div>${selected ? html`<strong>${selected}</strong> (${joints[selected].x}, ${joints[selected].y})` : html`<span class="muted">No joint selected</span>`}</div>
          ${!disabled &&
          html`<div class="row">
            <button disabled=${!!preview} onClick=${() => setJoints(swapSides)}>Swap left and right</button>
            <button disabled=${!!preview} onClick=${() => setJoints(starts[dir].joints)}>Reset</button>
          </div>`}
        </div>
        <div class="card stack">
          <label>Motion
            <select value=${motion} onChange=${e => (setMotion(e.target.value), setPreview(undefined))}>
              ${motions.concat(draft && !motions.includes(draft.name) ? [draft.name] : []).map(m => html`<option value=${m}>${m}${playing && m === motion ? ' (edited)' : ''}</option>`)}
            </select>
          </label>
          <button disabled=${!motion} onClick=${() => (preview ? setPreview(undefined) : play())}>${preview ? 'Stop' : 'Play on this pose'}</button>
          <label>Zoom ${zoom}×<input type="range" min="1" max="16" value=${zoom} onInput=${e => setZoom(Number(e.target.value))} /></label>
        </div>
        ${!disabled &&
        html`<div class="card stack">
          <label>Note (optional)<textarea value=${note} onInput=${e => setNote(e.target.value)} placeholder=${notePlaceholder ?? 'e.g. the estimate had the arms swapped facing north'} /></label>
          <div class="row">
            <button class="primary" disabled=${busy} onClick=${submit}>${saveLabel}</button>
            ${cancel && html`<button class="danger" disabled=${busy} onClick=${cancel}>Cancel</button>`}
          </div>
          ${error && html`<p class="error-box">${error}</p>`}
        </div>`}
      </div>
    </div>
  `;
}

// -----------------------------------------------------------------------------
// Joints and motions from the Asset page (Phase 6): applied now, redraws queued
// -----------------------------------------------------------------------------

/** Queue one pose task per animation whose frames were drawn from what changed */
async function queueRedraws(groups, why) {
  const made = [];
  for (const g of groups) {
    made.push(
      await api('tasks', {
        method: 'POST',
        body: {
          kind: 'pose',
          title: `Redraw ${g.animation} of ${g.assetId}: ${why.short}`,
          assetId: g.assetId,
          scope: { stage: 'frames', animation: g.animation, ...(g.directions.length ? { directions: g.directions } : {}) },
          instructions: `${why.long} Redraw ${g.animation}${g.directions.length ? ` (${g.directions.join(', ')})` : ''} from the skeleton with animate_from_skeleton, then check it with qa_report.`,
          status: 'queued',
        },
      })
    );
  }
  return made;
}

const motionProgress = (i, frames, mode) => (mode === 'repeat' ? i / frames : frames > 1 ? i / (frames - 1) : 0);
const near = (a, b) => Math.abs(a - b) < 1e-6;

/** A track's value at a progress, linear between stops (the server eases them; this is for the sliders) */
function trackAt(track, p) {
  const stops = [...track.stops].sort((a, b) => a.progress - b.progress);
  if (p <= stops[0].progress) return stops[0].value;
  for (let i = 1; i < stops.length; i++) {
    if (p <= stops[i].progress) {
      const a = stops[i - 1];
      const b = stops[i];
      return a.value + ((b.value - a.value) * (p - a.progress)) / (b.progress - a.progress || 1);
    }
  }
  return stops[stops.length - 1].value;
}

/** Joints drawn small, for the keyframe strip */
function MiniPose({ joints, box, size = 64, contact }) {
  if (!joints) return html`<svg width=${size} height=${size}></svg>`;
  const { x, y, w, h } = box;
  const sw = Math.max(w, h) / 40;
  return html`<svg width=${size} height=${size} viewBox=${`${x} ${y} ${w} ${h}`} class=${contact ? 'contact' : ''}>
    ${poseSegments(joints).map(sg => html`<line x1=${sg.a.x} y1=${sg.a.y} x2=${sg.b.x} y2=${sg.b.y} stroke=${sg.colour} stroke-width=${sw * 2} stroke-linecap="round" />`)}
  </svg>`;
}

/**
 * The keyframe strip: one motion of the skeleton, frame by frame on the pose on screen. Pick a frame,
 * then move the bone sliders to key it; keys are the frames with a stop. Saving replaces the motion on
 * the skeleton (free), then offers to queue the redraw of frames drawn from it.
 */
function MotionStrip({ skeleton, view, draft, onDraft, preview, onSaved }) {
  const names = Object.keys(skeleton.animations);
  const [name, setName] = useState(() => names.find(n => /walk/.test(n)) ?? names[0] ?? '');
  const [sel, setSel] = useState(0);
  const [strip, setStrip] = useState();
  const [newName, setNewName] = useState('');
  const [addBone, setAddBone] = useState('');
  const [error, setError] = useState();
  const [busy, setBusy] = useState(false);
  const base = skeleton.animations[name];
  const m = draft?.name === name ? draft.motion : base;
  const dirty = draft?.name === name;
  const bones = [...skeleton.bones.map(b => b.name), 'root.x', 'root.y'];
  const restOf = bone => skeleton.bones.find(b => b.name === bone)?.angle ?? 0;

  useEffect(() => {
    if (!m || !view) return;
    let live = true;
    const t = setTimeout(
      () =>
        preview({ direction: view.dir, joints: view.joints, motion: name, draft: m })
          .then(r => live && setStrip(r.frames))
          .catch(e => live && setError(e.message)),
      150
    );
    return () => ((live = false), clearTimeout(t));
  }, [m, view?.dir, view?.joints, name]);

  if (!m) {
    return html`<div class="card stack"><h2>Motion keyframes</h2><p class="muted" style="margin:0">This skeleton has no motions yet. Ask Claude for one (skeleton_animate), or start from a template.</p></div>`;
  }
  const change = fn => {
    const next = JSON.parse(JSON.stringify(m));
    fn(next);
    onDraft({ name, motion: next });
  };
  const p = motionProgress(sel, m.frames, m.mode);
  const keys = [...new Set(Object.values(m.tracks).flatMap(t => t.stops.map(st => st.progress)))].filter(k => !(m.mode === 'repeat' && near(k, 1))).sort((a, b) => a - b);
  const isKey = i => keys.some(k => near(k, motionProgress(i, m.frames, m.mode)));
  const setStop = (bone, value) =>
    change(next => {
      const track = (next.tracks[bone] ??= { stops: [] });
      const at = track.stops.find(st => near(st.progress, p));
      if (at) at.value = value;
      else track.stops.push({ progress: p, value });
      track.stops.sort((a, b) => a.progress - b.progress);
      // a loop's closing stop follows its opening one
      if (next.mode === 'repeat' && near(p, 0)) {
        const end = track.stops.find(st => near(st.progress, 1));
        if (end) end.value = value;
      }
    });
  const removeKey = () =>
    change(next => {
      for (const [bone, track] of Object.entries(next.tracks)) {
        track.stops = track.stops.filter(st => !near(st.progress, p));
        if (!track.stops.length) delete next.tracks[bone];
      }
    });
  const all = (strip ?? []).flatMap(j => Object.values(j));
  const box = all.length
    ? (() => {
        const xs = all.map(j => j.x);
        const ys = all.map(j => j.y);
        const pad = 4;
        const x = Math.min(...xs) - pad;
        const y = Math.min(...ys) - pad;
        const w = Math.max(...xs) + pad - x;
        const h = Math.max(...ys) + pad - y;
        const sz = Math.max(w, h);
        return { x: x - (sz - w) / 2, y: y - (sz - h) / 2, w: sz, h: sz };
      })()
    : { x: 0, y: 0, w: 1, h: 1 };
  const fps = Math.round((m.frames / m.duration) * 100) / 100;
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api(`skeletons/${encodeURIComponent(skeleton.id)}/motions/${encodeURIComponent(name)}`, { method: 'POST', body: m });
      onDraft(undefined);
      onSaved(r);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const tracked = bones.filter(b => m.tracks[b]);
  return html`<div class="card stack motion-strip">
    <div class="row" style="justify-content:space-between">
      <h2 style="margin:0">Motion keyframes</h2>
      <div class="row">
        <select value=${name} aria-label="Motion" onChange=${e => (setName(e.target.value), setSel(0))}>
          ${names.concat(draft && !names.includes(draft.name) ? [draft.name] : []).map(n => html`<option value=${n}>${n}${draft?.name === n ? ' (edited)' : ''}</option>`)}
        </select>
        <input type="text" style="width:110px" value=${newName} placeholder="new motion" aria-label="New motion name" onInput=${e => setNewName(e.target.value.trim())} />
        <button disabled=${!/^[a-z0-9][a-z0-9-_]*$/.test(newName) || names.includes(newName)} title="Start a new motion from this one" onClick=${() => (onDraft({ name: newName, motion: JSON.parse(JSON.stringify(m)) }), setName(newName), setNewName(''))}>Copy as new</button>
      </div>
    </div>
    <div class="row">
      <label class="row" style="gap:4px">frames <input type="number" min="2" max="32" style="width:60px" value=${m.frames} onChange=${e => change(n => {
        n.frames = Math.max(2, Number(e.target.value) || 2);
        n.duration = n.frames / fps;
        n.contacts = n.contacts?.filter(c => c < n.frames);
      })} /></label>
      <label class="row" style="gap:4px">fps <input type="number" min="1" max="60" step="0.5" style="width:60px" value=${fps} onChange=${e => change(n => void (n.duration = n.frames / Math.max(1, Number(e.target.value) || 10)))} /></label>
      <label class="row" style="gap:4px">mode
        <select value=${m.mode} onChange=${e => change(n => void (n.mode = e.target.value))}>
          ${['repeat', 'play-once-and-stop', 'play-once-and-reset'].map(x => html`<option value=${x}>${x}</option>`)}
        </select>
      </label>
      <label class="row" style="gap:4px"><input type="checkbox" checked=${m.groundLock} onChange=${e => change(n => void (n.groundLock = e.target.checked))} /> keep a foot on the ground</label>
    </div>
    <div class="strip keys">
      ${Array.from({ length: m.frames }, (_, i) => html`<div class=${`f${i === sel ? ' cur' : ''}${isKey(i) ? ' key' : ''}`} onClick=${() => setSel(i)} title=${`Frame ${i + 1}${isKey(i) ? ' (a key)' : ''}`}>
        <${MiniPose} joints=${strip?.[i]} box=${box} contact=${m.contacts?.includes(i)} />
        <span>${i + 1}${isKey(i) ? ' ◆' : ''}</span>
        <label style="display:block" onClick=${e => e.stopPropagation()}><input type="checkbox" checked=${!!m.contacts?.includes(i)} onChange=${() => change(n => void (n.contacts = (n.contacts ?? []).includes(i) ? n.contacts.filter(c => c !== i) : [...(n.contacts ?? []), i].sort((a, b) => a - b)))} /> contact</label>
      </div>`)}
    </div>
    <div class="row">
      <strong>Frame ${sel + 1}</strong>
      <span class="muted">progress ${Math.round(p * 1000) / 1000} · ${isKey(sel) ? 'a key: the sliders set its stops' : 'between keys: moving a slider adds a key here'}</span>
      ${isKey(sel) && keys.length > 1 && html`<button class="link" onClick=${removeKey}>remove this key</button>`}
    </div>
    <div class="bones">
      ${tracked.map(bone => {
        const root = bone.startsWith('root.');
        const v = trackAt(m.tracks[bone], p);
        // angles can run past ±180 (a swing through the back): the range covers the track's own values
        const vals = m.tracks[bone].stops.map(st => st.value);
        const lo = root ? Math.min(-1, ...vals) : Math.min(-180, Math.floor(Math.min(...vals) - 45));
        const hi = root ? Math.max(1, ...vals) : Math.max(180, Math.ceil(Math.max(...vals) + 45));
        return html`<label class="row bone" title=${root ? 'in leg lengths (y down)' : 'degrees, relative to the parent bone'}>
          <span class="mono">${bone}</span>
          <input type="range" min=${lo} max=${hi} step=${root ? 0.01 : 1} value=${v} onInput=${e => setStop(bone, Number(e.target.value))} />
          <span class="mono">${root ? v.toFixed(2) : Math.round(v)}</span>
        </label>`;
      })}
    </div>
    <div class="row">
      <select value=${addBone} aria-label="Bone to add a track for" onChange=${e => setAddBone(e.target.value)}>
        <option value="">add a bone…</option>
        ${bones.filter(b => !m.tracks[b]).map(b => html`<option value=${b}>${b}</option>`)}
      </select>
      <button disabled=${!addBone} onClick=${() => (setStop(addBone, addBone.startsWith('root.') ? 0 : restOf(addBone)), setAddBone(''))}>Add track</button>
    </div>
    <div class="row">
      <button class="primary" disabled=${!dirty || busy} onClick=${save}>Save motion</button>
      ${dirty && html`<button class="link" onClick=${() => onDraft(undefined)}>Undo changes</button>`}
      <span class="muted">Play on this pose (above) plays the edited motion. Saving changes the skeleton for every character that uses it.</span>
    </div>
    ${error && html`<p class="error-box">${error}</p>`}
  </div>`;
}

/** #/rig/<asset>: the skeleton editor and the keyframe strip, from the Asset page */
function RigPage({ assetId }) {
  const rig = useApi(`assets/${encodeURIComponent(assetId)}/rig`);
  const [view, setView] = useState();
  const [draft, setDraft] = useState();
  const [offer, setOffer] = useState(); // { groups, why, label }
  const [message, setMessage] = useState();
  const [error, setError] = useState();
  if (rig.error && !rig.data)
    return html`<div class="row" style="margin-bottom:8px">
        <a class="back" href=${`#/asset/${encodeURIComponent(assetId)}`} title="Back to the asset" aria-label="Back to the asset">‹</a>
        <h1 style="margin:0">Joints: ${assetId}</h1>
      </div>
      <p class="error-box">${rig.error}</p>`;
  const r = rig.data;
  if (!r) return html`<p class="muted">Loading…</p>`;
  const byAnimation = list => {
    const groups = {};
    for (const key of list) {
      const [animation, direction] = key.split('/');
      (groups[animation] ??= { assetId, animation, directions: [] }).directions.push(direction);
    }
    return Object.values(groups);
  };
  const queue = async () => {
    setError(undefined);
    try {
      const made = await queueRedraws(offer.groups, offer.why);
      setOffer(undefined);
      setMessage(html`Queued for Claude: ${made.map((t, i) => html`${i ? ', ' : ''}<a href=${`#/task/${t.id}`}>${t.title}</a>`)}.`);
    } catch (e) {
      setError(e.message);
    }
  };
  return html`
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <div class="row">
        <a class="back" href=${`#/asset/${encodeURIComponent(assetId)}`} title="Back to the asset" aria-label="Back to the asset">‹</a>
        <h1 style="margin:0">Joints: ${assetId}</h1>
      </div>
      <span class="muted">skeleton ${r.skeleton}</span>
    </div>
    ${r.missing?.length > 0 && html`<p class="muted" style="margin-top:0">No still to pose facing ${r.missing.join(', ')} yet.</p>`}
    <p class="muted" style="margin-top:0">Joints and motions are saved at once and cost nothing. Frames drawn from the old ones don't move by themselves: after saving, you can queue their redraw for Claude.</p>
    ${message && html`<p class="notice">${message}</p>`}
    ${error && html`<p class="error-box">${error}</p>`}
    ${offer &&
    html`<div class="notice stack">
      <div>${offer.label}</div>
      <div class="row">
        <button class="primary" onClick=${queue}>Queue the redraw</button>
        <button onClick=${() => setOffer(undefined)}>Not now</button>
      </div>
    </div>`}
    <${PoseEditor}
      starts=${r.poses}
      stills=${r.stills}
      motions=${r.motions}
      draft=${draft}
      onView=${setView}
      saveLabel="Save joints"
      notePlaceholder="Why they moved (goes into the redraw task)"
      preview=${body => api(`assets/${encodeURIComponent(assetId)}/rig/preview`, { method: 'POST', body })}
      save=${async body => {
        const res = await api(`assets/${encodeURIComponent(assetId)}/rig`, { method: 'POST', body });
        await rig.reload();
        setMessage(res.changed.length ? `Saved the joints of ${res.changed.join(', ')}.` : res.saved.length ? `Saved ${res.saved.join(', ')}.` : 'Nothing had moved.');
        const groups = byAnimation(res.redraw);
        if (groups.length)
          setOffer({
            groups,
            label: `Drawn from the old joints: ${res.redraw.join(', ')}.`,
            why: { short: 'joints changed', long: `The joints of ${res.changed.join(', ')} were moved in the skeleton editor${res.note ? ` (${res.note})` : ''}.` },
          });
      }}
    />
    <div style="margin-top:16px">
      <${MotionStrip}
        skeleton=${r.skeletonData}
        view=${view}
        draft=${draft}
        onDraft=${setDraft}
        preview=${body => api(`assets/${encodeURIComponent(assetId)}/rig/preview`, { method: 'POST', body })}
        onSaved=${async res => {
          await rig.reload();
          setMessage(`Saved the motion ${res.motion}.`);
          const groups = res.redraw.filter(g => g.directions.length);
          if (groups.length)
            setOffer({
              groups,
              label: `Drawn from the old ${res.motion}: ${groups.map(g => `${g.assetId} ${g.animation} (${g.directions.join(', ')})`).join('; ')}.`,
              why: { short: `${res.motion} motion changed`, long: `The ${res.skeleton} skeleton's ${res.motion} motion was edited on the keyframe strip.` },
            });
        }}
      />
    </div>
  `;
}

// -----------------------------------------------------------------------------
// Asset editor: playback, onion skin, pivot / baseline / attachment points, QA
// -----------------------------------------------------------------------------

function loadImages(urls) {
  return Promise.all(
    urls.map(
      src =>
        new Promise(resolve => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = src;
        })
    )
  );
}

const ZOOM_MIN = 0.1;
const ZOOM_MAX = 64;
/** Space around the frame inside the viewer, so its edges can be scrolled clear of the border. */
const VIEW_PAD = 24;
const clampZoom = s => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, s));
const isTyping = el =>
  !!el && (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'range', 'button'].includes(el.type)));

/** Zoom by a factor. Pixel art snaps to whole multiples at 100% and above, moving at least one step. */
function stepZoom(s, factor, pixel) {
  let next = s * factor;
  if (pixel && next >= 1) next = factor > 1 ? Math.max(Math.round(next), Math.floor(s) + 1) : Math.min(Math.round(next), Math.ceil(s) - 1);
  if (pixel && factor < 1 && s > 1 && next < 1) next = 1;
  return clampZoom(next);
}

/**
 * Pan and zoom for one image in a `.viewer`: the image is drawn into a viewport-sized canvas laid over a
 * scrolling "sizer", so the scrollbars match the zoomed image at any zoom without a huge canvas.
 * `iw`×`ih` is the image in source pixels, and 100% zoom shows it `baseW` screen pixels wide (the asset
 * canvas width, for raw frames of another size). Until the user picks a zoom the image is fitted to the
 * viewer, no bigger than `fitCap`; a new `fitKey` fits again. The wheel zooms around the cursor, and
 * holding Space or the middle button pans.
 */
function usePanZoom({ ready, image, fitKey, iw, ih, baseW = iw, pixel, fitCap = 8 }) {
  const [scale, setScale] = useState();
  const [vp, setVp] = useState({ w: 0, h: 0 });
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [outHeld, setOutHeld] = useState(false);
  const [dragging, setDragging] = useState(false);
  const scrollRef = useRef();
  const anchorRef = useRef();
  const dragRef = useRef();
  const fittedRef = useRef();
  const wheelRef = useRef(0);
  const liveRef = useRef();

  const s = scale ?? 1;
  const k = (s * baseW) / iw; // screen px per source px
  const cw = iw * k;
  const ch = ih * k;
  // The sizer depends only on the image, never on the viewport: sizing it to the viewport made a loop in
  // browsers whose scrollbars take up room (a fractional viewer height rounds up in clientHeight, so the
  // sizer overflowed by a fraction of a pixel, scrollbars appeared, the viewport shrank, they vanished...).
  // An image smaller than the viewport is centred by its offset instead.
  const sizerW = Math.ceil(cw + 2 * VIEW_PAD);
  const sizerH = Math.ceil(ch + 2 * VIEW_PAD);
  const x0 = Math.round(Math.max(VIEW_PAD, (vp.w - cw) / 2));
  const y0 = Math.round(Math.max(VIEW_PAD, (vp.h - ch) / 2));

  const fitScale = (cap = Infinity) => {
    // 2px spare so a fitted image can't overflow a viewport whose real size is a fraction smaller than
    // clientWidth/clientHeight say (that would bring in scrollbars, shrink the viewport and refit, in a loop)
    const spare = 2 * VIEW_PAD + 2;
    let f = Math.min((vp.w - spare) / baseW, (vp.h - spare) / ((ih * baseW) / iw));
    if (pixel && f >= 1) f = Math.floor(f);
    return clampZoom(Math.min(f, cap));
  };

  /** Zoom to `next`, keeping the point under (mx, my) in the viewer still (the centre by default). */
  const zoomTo = (next, mx = vp.w / 2, my = vp.h / 2) => {
    const el = scrollRef.current;
    next = clampZoom(next);
    fittedRef.current = fitKey; // the user has chosen a zoom: stop auto-fitting
    if (!el || next === s) return;
    anchorRef.current = { px: (mx + el.scrollLeft - x0) / s, py: (my + el.scrollTop - y0) / s, mx, my };
    setScale(next);
  };
  liveRef.current = { zoomTo, s, pixel };

  // fit the image until the user picks a zoom; following the viewer's size covers layout settling after
  // load and window resizes
  useEffect(() => {
    if (!vp.w || !image || fittedRef.current === fitKey) return;
    setScale(fitScale(fitCap));
  }, [vp.w, vp.h, image, fitKey]);

  // the viewport size, which shrinks when scrollbars appear
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setVp({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ready]);

  // the mouse wheel zooms around the cursor
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = e => {
      e.preventDefault();
      const { zoomTo, s, pixel } = liveRef.current;
      const dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 800 : 1);
      const r = el.getBoundingClientRect();
      if (!pixel) return zoomTo(s * Math.exp(-dy * 0.002), e.clientX - r.left, e.clientY - r.top);
      // pixel art moves in whole steps: one per wheel notch, or per ~notch of trackpad travel
      wheelRef.current += dy;
      if (Math.abs(wheelRef.current) < 50) return;
      const factor = wheelRef.current < 0 ? 1.25 : 0.8;
      wheelRef.current = 0;
      zoomTo(stepZoom(s, factor, true), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ready]);

  // hold Space to pan; Alt/Shift turns the zoom tool to zoom out
  useEffect(() => {
    const down = e => {
      if (e.key === 'Alt' || e.key === 'Shift') setOutHeld(true);
      if (e.code !== 'Space' || isTyping(e.target) || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      setSpaceHeld(true);
    };
    const up = e => {
      if (e.key === 'Alt' || e.key === 'Shift') setOutHeld(false);
      if (e.code === 'Space') {
        if (!isTyping(e.target)) e.preventDefault(); // stops a focused button from being pressed
        setSpaceHeld(false);
      }
    };
    const blur = () => (setSpaceHeld(false), setOutHeld(false));
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => (window.removeEventListener('keydown', down), window.removeEventListener('keyup', up), window.removeEventListener('blur', blur));
  }, []);

  // after a zoom, scroll so the anchor point stays under the cursor
  useLayoutEffect(() => {
    const a = anchorRef.current;
    const el = scrollRef.current;
    anchorRef.current = undefined;
    if (!a || !el) return;
    el.scrollLeft = a.px * s + x0 - a.mx;
    el.scrollTop = a.py * s + y0 - a.my;
  }, [scale]);

  /** Pointer down in the viewer with `tool` ('pan', 'zoom' or another, which calls `other(mx, my)`) */
  const pointerDown = (e, tool, other) => {
    const el = scrollRef.current;
    const r = el.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    if (mx >= el.clientWidth || my >= el.clientHeight) return; // on a scrollbar
    const mode = e.button === 1 || spaceHeld || tool === 'pan' ? 'pan' : e.button === 0 ? tool : undefined;
    if (mode === 'pan') {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      dragRef.current = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop };
      setDragging(true);
    } else if (mode === 'zoom') zoomTo(stepZoom(s, e.altKey || e.shiftKey ? 0.5 : 2, pixel), mx, my);
    else if (mode) other?.(mx, my);
  };
  const pointerMove = e => {
    const g = dragRef.current;
    if (!g) return;
    scrollRef.current.scrollLeft = g.sl - (e.clientX - g.x);
    scrollRef.current.scrollTop = g.st - (e.clientY - g.y);
  };
  const endDrag = () => {
    dragRef.current = undefined;
    setDragging(false);
  };
  const cursor = (tool, idle = 'default') =>
    dragging ? 'grabbing' : spaceHeld || tool === 'pan' ? 'grab' : tool === 'zoom' ? (outHeld ? 'zoom-out' : 'zoom-in') : idle;

  return { scrollRef, vp, s, k, cw, ch, sizerW, sizerH, x0, y0, fitScale, zoomTo, pointerDown, pointerMove, endDrag, cursor };
}

/** Size a viewer's canvas to the w×h viewport at device resolution and clear it; drawing is in CSS pixels. */
function beginViewerDraw(c, w, h) {
  const dpr = window.devicePixelRatio || 1;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
  }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return ctx;
}

/** The checkerboard behind a cw×ch image at (left, top), drawn only where it's inside the w×h viewport */
function drawChecker(ctx, left, top, cw, ch, w, h, tile) {
  const vx0 = Math.max(0, left);
  const vy0 = Math.max(0, top);
  const vx1 = Math.min(w, left + cw);
  const vy1 = Math.min(h, top + ch);
  if (vx1 <= vx0 || vy1 <= vy0) return;
  const cs = getComputedStyle(document.documentElement);
  ctx.save();
  ctx.beginPath();
  ctx.rect(vx0, vy0, vx1 - vx0, vy1 - vy0);
  ctx.clip();
  ctx.fillStyle = cs.getPropertyValue('--cell').trim();
  ctx.fillRect(vx0, vy0, vx1 - vx0, vy1 - vy0);
  ctx.fillStyle = cs.getPropertyValue('--cell2').trim();
  for (let j = Math.floor((vy0 - top) / tile); j < Math.ceil((vy1 - top) / tile); j++)
    for (let i = Math.floor((vx0 - left) / tile); i < Math.ceil((vx1 - left) / tile); i++)
      if ((i + j) & 1) ctx.fillRect(left + i * tile, top + j * tile, tile, tile);
  ctx.restore();
}

/** The zoom slider, percentage box and Fit button for a `usePanZoom` viewer */
function ZoomControls({ pz, pixel, pctTitle, fitTitle }) {
  const { s, zoomTo, fitScale } = pz;
  return html`
    <label class="row" style="gap:6px">
      zoom
      <input
        type="range"
        min=${Math.log2(ZOOM_MIN)}
        max=${Math.log2(ZOOM_MAX)}
        step="0.01"
        value=${Math.log2(s)}
        onInput=${e => {
          const v = 2 ** Number(e.target.value);
          zoomTo(pixel && v >= 1 ? Math.round(v) : v);
        }}
      />
    </label>
    <label class="row" style="gap:4px" title=${pctTitle}>
      <input
        type="number"
        class="zoom-pct"
        aria-label="Zoom percent"
        min=${ZOOM_MIN * 100}
        max=${ZOOM_MAX * 100}
        step="1"
        value=${Math.round(s * 100)}
        onChange=${e => {
          const v = Number(e.target.value);
          const next = v > 0 ? clampZoom(v / 100) : s;
          e.target.value = Math.round(next * 100);
          zoomTo(next);
        }}
      />%
    </label>
    <button title=${fitTitle} onClick=${() => zoomTo(fitScale())}>Fit</button>
  `;
}

/** One image at full size in a modal, with the asset viewer's pan and zoom. Esc or the backdrop closes it. */
function ImageModal({ src, title, pixel, onClose }) {
  const dialogRef = useRef();
  const canvasRef = useRef();
  const drawRef = useRef();
  const [img, setImg] = useState();
  const [failed, setFailed] = useState(false);
  const [tool, setTool] = useState('pan');

  useEffect(() => {
    let live = true;
    setImg(undefined);
    setFailed(false);
    loadImages([src]).then(([i]) => live && (i ? setImg(i) : setFailed(true)));
    return () => (live = false);
  }, [src]);

  useLayoutEffect(() => {
    const dlg = dialogRef.current;
    dlg.showModal();
    return () => dlg.open && dlg.close();
  }, []);

  // Esc closes; H and Z pick the tools, as in the asset viewer
  useEffect(() => {
    const down = e => {
      if (e.key === 'Escape') return e.preventDefault(), onClose();
      if (isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const t = { h: 'pan', z: 'zoom' }[e.key.toLowerCase()];
      if (t) setTool(t);
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, []);

  const pz = usePanZoom({ ready: true, image: img, fitKey: src, iw: img?.naturalWidth ?? 1, ih: img?.naturalHeight ?? 1, pixel });

  drawRef.current = () => {
    const c = canvasRef.current;
    const el = pz.scrollRef.current;
    if (!c || !el) return;
    const { w, h } = pz.vp;
    const ctx = beginViewerDraw(c, w, h);
    if (!img) return;
    const left = pz.x0 - el.scrollLeft;
    const top = pz.y0 - el.scrollTop;
    drawChecker(ctx, left, top, pz.cw, pz.ch, w, h, pixel ? Math.max(8, Math.round(2 * pz.k)) : 12);
    ctx.imageSmoothingEnabled = !pixel;
    ctx.drawImage(img, left, top, pz.cw, pz.ch);
  };
  useLayoutEffect(() => drawRef.current());

  // closing unmounts the modal, whose cleanup closes the <dialog>: its own close event isn't relied on
  const close = () => onClose();
  return html`
    <dialog
      class=${`image-modal${pixel ? ' crisp' : ''}`}
      ref=${dialogRef}
      onCancel=${e => (e.preventDefault(), close())}
      onClick=${e => e.target === dialogRef.current && close()}
    >
      <div class="image-modal-body">
        <div class="row" style="justify-content:space-between">
          <div class="row" style="gap:8px">
            <strong style="overflow-wrap:anywhere">${title}</strong>
            ${img && html`<span class="muted">${img.naturalWidth}×${img.naturalHeight}</span>`}
          </div>
          <button title="Close (Esc)" onClick=${close}>Close</button>
        </div>
        <div class="row">
          <span class="seg">
            ${[
              ['pan', 'Pan', 'Drag to move around (H, or hold Space)'],
              ['zoom', 'Zoom', 'Click to zoom in, Alt- or Shift-click to zoom out (Z)'],
            ].map(([t, label, tip]) => html`<button class=${tool === t ? 'on' : ''} title=${tip} onClick=${() => setTool(t)}>${label}</button>`)}
          </span>
          <${ZoomControls} pz=${pz} pixel=${pixel} pctTitle="Zoom, relative to the image's own size" fitTitle="Fit the image in the viewer" />
        </div>
        <div class="viewer">
          <div
            class="viewer-scroll"
            ref=${pz.scrollRef}
            style=${{ cursor: pz.cursor(tool) }}
            onScroll=${() => drawRef.current()}
            onPointerDown=${e => pz.pointerDown(e, tool)}
            onPointerMove=${pz.pointerMove}
            onPointerUp=${pz.endDrag}
            onPointerCancel=${pz.endDrag}
            onMouseDown=${e => e.button === 1 && e.preventDefault()}
          >
            <div style=${{ width: `${pz.sizerW}px`, height: `${pz.sizerH}px` }}></div>
          </div>
          <canvas ref=${canvasRef}></canvas>
          ${!img && html`<p class="muted empty">${failed ? "This image couldn't be loaded." : 'Loading…'}</p>`}
        </div>
      </div>
    </dialog>
  `;
}

// -----------------------------------------------------------------------------
// Markup (Phase 6): annotations, a mask and a paint-over, drawn on the asset viewer
// -----------------------------------------------------------------------------

const MARK_COLOUR = '#ff3b30';
/** [tool, label, tip, key]: beside the viewer's V/H/Z */
const MARK_TOOLS = [
  ['pin', 'Pin', 'Click to pin a note on a spot (P)', 'p'],
  ['box', 'Box', 'Drag a box round an area (R)', 'r'],
  ['stroke', 'Arrow', 'Drag a line, with an arrowhead if ticked (D)', 'd'],
  ['mask', 'Mask', 'Paint what Claude may change, on a raw frame (M). Alt or E erases.', 'm'],
  ['paint', 'Paint', 'Paint roughly what you want, on a raw frame (B). Alt or E erases.', 'b'],
  ['pick', 'Pick', 'Pick a paint colour from the frame (I)', 'i'],
];
const NOTE_TOOLS = ['pin', 'box', 'stroke'];
const LAYER_TOOLS = ['mask', 'paint'];

const emptyMarkup = () => ({ stage: undefined, annotations: [], mask: null, paint: null, changed: { annotations: false, mask: false, paint: false } });
const nextMarkId = list => list.reduce((m, a) => Math.max(m, a.id), 0) + 1;
const markLabel = a => `${a.id}. ${a.note || a.type}`;

function drawBadge(ctx, x, y, n, colour) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 9, 0, Math.PI * 2);
  ctx.fillStyle = colour;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 11px system-ui';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(n), x, y + 0.5);
  ctx.restore();
}

/** One annotation on the viewer: `left`/`top` is the frame's corner on screen, `k` screen px per frame px */
function drawMark(ctx, a, left, top, k, { faded } = {}) {
  const c = a.colour ?? MARK_COLOUR;
  const at = v => v + 0.5;
  ctx.save();
  ctx.globalAlpha = faded ? 0.5 : 1;
  ctx.strokeStyle = c;
  ctx.fillStyle = c;
  ctx.lineWidth = 2.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (a.type === 'box') {
    ctx.strokeRect(left + a.rect.x * k, top + a.rect.y * k, a.rect.width * k, a.rect.height * k);
    if (a.id) drawBadge(ctx, left + a.rect.x * k, top + a.rect.y * k, a.id, c);
  } else if (a.type === 'pin') {
    const x = left + at(a.x) * k;
    const y = top + at(a.y) * k;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(5, k / 2 + 2), 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 2, 0, Math.PI * 2);
    ctx.fill();
    if (a.id) drawBadge(ctx, x + 14, y - 14, a.id, c);
  } else {
    const pts = a.points.map(([x, y]) => [left + at(x) * k, top + at(y) * k]);
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
    if (a.arrow && pts.length > 1) {
      const [x1, y1] = pts[pts.length - 2];
      const [x2, y2] = pts[pts.length - 1];
      const ang = Math.atan2(y2 - y1, x2 - x1);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - 13 * Math.cos(ang + 0.45), y2 - 13 * Math.sin(ang + 0.45));
      ctx.lineTo(x2 - 13 * Math.cos(ang - 0.45), y2 - 13 * Math.sin(ang - 0.45));
      ctx.closePath();
      ctx.fill();
    }
    if (a.id) drawBadge(ctx, pts[0][0], pts[0][1], a.id, c);
  }
  ctx.restore();
}

/** Drop near-duplicate points from a freehand line, so a stroke stays small */
function simplifyPoints(points, min = 1.5) {
  const out = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= min) out.push(p);
  }
  const end = points[points.length - 1];
  if (out.length && end && out[out.length - 1] !== end) out.push(end);
  return out;
}

/**
 * `target` is what the markup is for: { task } (a task view, opened from the Task page), { request } (an
 * annotate or look request), or nothing (a new task). `initial` is { stage, anim, dir, frame } to open on.
 */
/**
 * On a reference or a mockup: its images with the ref: spec each one goes by (labels editable), and the
 * assets drawn from it. On any other asset: the references it's drawn from, which Claude sends with every
 * generation of it that names none.
 */
function ReferencesCard({ d, library, onChange }) {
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

function AssetEditor({ assetId, review, onReviewed, target, initial }) {
  const data = useApi(`assets/${assetId}`);
  const [stage, setStage] = useState();
  const [anim, setAnim] = useState();
  const [dir, setDir] = useState();
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [onion, setOnion] = useState(false);
  const [viewTool, setViewTool] = useState(target?.request?.kind === 'annotate' ? 'pin' : target?.request ? 'pan' : 'place');
  const [candidate, setCandidate] = useState(); // { gi, fi }: a candidate shown instead of the frames
  const [candImg, setCandImg] = useState();
  const viewerRef = useRef();
  const drawRef = useRef();
  const [tool, setTool] = useState('pivot');
  const [pointName, setPointName] = useState('hand-right');
  const [draft, setDraft] = useState();
  const [qa, setQa] = useState();
  const [message, setMessage] = useState();
  const [error, setError] = useState();
  const [notes, setNotes] = useState('');
  const [images, setImages] = useState([]);
  const canvasRef = useRef();
  // markup
  // Claude's marks, or a request already answered: shown, not edited
  const lookOnly = target?.request?.kind === 'look' || (!!target?.request && target.request.status !== 'pending');
  const notesOnly = target?.request?.kind === 'annotate';
  const [markup, setMarkup] = useState(emptyMarkup);
  const [brush, setBrush] = useState();
  const [paintColour, setPaintColour] = useState('#ffffff');
  const [maskOpacity, setMaskOpacity] = useState(0.5);
  const [paintOpacity, setPaintOpacity] = useState(1);
  const [arrow, setArrow] = useState(true);
  const [erase, setErase] = useState(false);
  const [altHeld, setAltHeld] = useState(false);
  const [focusMark, setFocusMark] = useState();
  const [hint, setHint] = useState();
  const gestureRef = useRef();
  const pendingFrame = useRef(initial?.frame ? initial.frame - 1 : undefined);
  const markupLoaded = useRef(false);
  const addedRef = useRef();
  const style = useApi(target?.request ? null : 'style');
  const [scopeEdit, setScopeEdit] = useState();
  const [draftTask, setDraftTask] = useState({ kind: 'edit', title: '', instructions: '' });
  const [cut, setCut] = useState({ id: '', description: '' });
  const library = useApi(target?.request ? null : 'assets');
  const [markNote, setMarkNote] = useState('');
  const [saving, setSaving] = useState(false);

  // a new mark's note field takes the focus, ready to type (Enter or Esc hands the keys back to the tools).
  // After the click: its mousedown would otherwise move the focus away again.
  useLayoutEffect(() => {
    const id = addedRef.current;
    if (id === undefined) return;
    addedRef.current = undefined;
    setTimeout(() => document.querySelector(`[data-mark="${id}"]`)?.focus(), 0);
  });

  const d = data.data;
  const asset = d?.asset;

  // a task's (or a request's) markup, once the asset is loaded
  useEffect(() => {
    if (markupLoaded.current || !d) return;
    const t = target?.task?.task;
    const r = target?.request;
    if (target && !t && !r) return; // still loading
    markupLoaded.current = true;
    if (r) {
      const marks = r.kind === 'look' ? r.payload.annotations : (r.result?.annotations ?? []);
      return setMarkup({ ...emptyMarkup(), stage: r.payload.stage, annotations: marks ?? [] });
    }
    if (!t) return;
    setMarkup({ ...emptyMarkup(), stage: t.scope?.stage ?? 'frames', annotations: t.annotations ?? [] });
    const files = target.task.files;
    (async () => {
      for (const [kind, url, at] of [
        ['mask', files.mask, t.attachments.maskAt],
        ['paint', files.paintover, t.attachments.paintoverAt],
      ]) {
        if (!url || !at) continue;
        const [a, dd, n] = at.split('/');
        const src = d.raw?.[a]?.[dd]?.[Number(n) - 1];
        const [img] = src ? await loadImages([src]) : [];
        if (!img) continue;
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        const canvas = kind === 'mask' ? await loadMaskLayer(url, w, h) : await loadPaintLayer(url, w, h);
        setMarkup(m => ({ ...m, [kind]: { at, canvas } }));
      }
    })();
  }, [d, target?.task?.task?.id, target?.request?.id]);


  // initialise selections and the editable draft when the asset loads
  useEffect(() => {
    if (!d) return;
    const first = !stage && initial;
    const st = stage ?? (first?.stage && Object.keys(d[first.stage] ?? {}).length ? first.stage : Object.keys(d.frames).length ? 'frames' : 'raw');
    const set = d[st];
    const want = anim ?? (first ? first.anim : undefined);
    const wantDir = dir ?? (first ? first.dir : undefined);
    const a = want && set[want] ? want : asset.defaultAnimation && set[asset.defaultAnimation] ? asset.defaultAnimation : Object.keys(set)[0];
    const dirs = a ? set[a] : {};
    const dd = wantDir && dirs[wantDir] ? wantDir : asset.defaultDirection && dirs[asset.defaultDirection] ? asset.defaultDirection : asset.directions.find(x => dirs[x]);
    if (first?.frame) setPlaying(false);
    setStage(st);
    setAnim(a);
    setDir(dd);
    if (!draft) {
      setDraft({
        pivot: { ...asset.pivot },
        baselineY: asset.baselineY,
        attachmentPoints: JSON.parse(JSON.stringify(asset.attachmentPoints ?? {})),
        animations: Object.fromEntries(
          Object.entries(asset.animations).map(([k, v]) => [k, { fps: v.fps, mode: v.mode, contacts: v.contacts ?? [] }])
        ),
      });
    }
  }, [d, stage]);

  const urls = useMemo(() => (d && stage && anim && dir ? d[stage]?.[anim]?.[dir] ?? [] : []), [d, stage, anim, dir]);
  useEffect(() => {
    let live = true;
    loadImages(urls).then(imgs => {
      if (!live) return;
      setImages(imgs);
      // a frame asked for (a mark to show) waits for its animation's frames to arrive
      const f = imgs.length ? pendingFrame.current : undefined;
      if (imgs.length) pendingFrame.current = undefined;
      setFrame(f !== undefined && f < imgs.length ? f : 0);
    });
    return () => (live = false);
  }, [urls.join('|')]);

  const candSrc = candidate ? d?.candidates?.[candidate.gi]?.files?.[candidate.fi] : undefined;
  useEffect(() => {
    if (!candSrc) return setCandImg(undefined);
    let live = true;
    loadImages([candSrc]).then(([img]) => live && setCandImg(img));
    return () => (live = false);
  }, [candSrc]);

  const spec = draft?.animations?.[anim];
  // playback
  useEffect(() => {
    if (!playing || candidate || images.length < 2) return;
    const t = setInterval(() => setFrame(f => (f + 1) % images.length), 1000 / (spec?.fps ?? 10));
    return () => clearInterval(t);
  }, [playing, candidate, images.length, spec?.fps]);

  // the viewer: display scale is relative to the asset canvas (1 = 100%), so raw images of another size
  // are shown at the canvas width; it fits the frame (no bigger than 800%) until the user picks a zoom
  const ready = !!(d && draft);
  const shown = candidate ? candImg : images[frame];
  const rawView = !!candidate || stage === 'raw';
  const W = asset?.canvas.width ?? 1;
  const H = asset?.canvas.height ?? 1;
  const pz = usePanZoom({
    ready,
    image: shown,
    fitKey: assetId,
    iw: rawView && shown ? shown.naturalWidth : W,
    ih: rawView && shown ? shown.naturalHeight : H,
    baseW: W,
    pixel: d?.pixel,
  });
  const { scrollRef, vp, k, cw, ch, x0, y0 } = pz;
  const editable = stage === 'frames' && !candidate;

  // keys: V/H/Z and the markup tools (P/R/D/M/B/I) pick tools, E toggles erasing, Esc leaves a candidate
  // (Space and Alt/Shift are usePanZoom's; Alt also erases while held)
  const pickToolRef = useRef();
  useEffect(() => {
    const down = e => {
      if (e.key === 'Alt') setAltHeld(true);
      if (isTyping(e.target) || e.ctrlKey || e.metaKey || e.code === 'Space') return;
      if (e.key === 'Escape') setCandidate(undefined);
      else if (!e.altKey && !e.repeat) {
        const key = e.key.toLowerCase();
        if (key === 'e') return setErase(x => !x);
        const t = { v: 'place', h: 'pan', z: 'zoom' }[key] ?? MARK_TOOLS.find(m => m[3] === key)?.[0];
        if (t === 'place' && target?.request) return;
        if (t) pickToolRef.current?.(t);
      }
    };
    const up = e => e.key === 'Alt' && setAltHeld(false);
    const blur = () => setAltHeld(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => (window.removeEventListener('keydown', down), window.removeEventListener('keyup', up), window.removeEventListener('blur', blur));
  }, []);

  // draw the visible part of the frame
  drawRef.current = () => {
    const c = canvasRef.current;
    const el = scrollRef.current;
    if (!c || !el || !asset || !draft) return;
    const w = vp.w;
    const h = vp.h;
    const ctx = beginViewerDraw(c, w, h);
    if (!shown) return;
    const left = x0 - el.scrollLeft;
    const top = y0 - el.scrollTop;
    ctx.imageSmoothingEnabled = !d.pixel;
    drawChecker(ctx, left, top, cw, ch, w, h, d.pixel ? Math.max(8, Math.round(2 * k)) : 12);
    if (!candidate && onion && images.length > 1) {
      // while painting, both neighbours show, so the change can be matched to the frames around it
      const around = LAYER_TOOLS.includes(viewTool) ? [-1, 1] : [-1];
      for (const step of around) {
        const near = images[(frame + step + images.length) % images.length];
        if (!near) continue;
        ctx.globalAlpha = 0.3;
        ctx.drawImage(near, left, top, cw, ch);
        ctx.globalAlpha = 1;
      }
    }
    ctx.drawImage(shown, left, top, cw, ch);
    if (!candidate) {
      const key = `${anim}/${dir}/${frame + 1}`;
      if (stage === 'raw') {
        for (const [layer, alpha] of [[markup.mask, maskOpacity], [markup.paint, paintOpacity]]) {
          if (!layer || layer.at !== key) continue;
          ctx.globalAlpha = alpha;
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(layer.canvas, left, top, cw, ch);
          ctx.globalAlpha = 1;
        }
      }
      if (!markup.stage || markup.stage === stage) {
        for (const a of markup.annotations) if (a.at === key) drawMark(ctx, a, left, top, k, { faded: focusMark !== undefined && focusMark !== a.id });
        const g = gestureRef.current;
        if (g?.mark) drawMark(ctx, g.mark, left, top, k);
      }
    }
    if (editable) {
      ctx.fillStyle = 'rgba(229,72,77,0.85)';
      ctx.fillRect(left, top + (draft.baselineY + 1) * k, cw, 1);
      const px = left + (draft.pivot.x + 0.5) * k;
      const py = top + (draft.pivot.y + 0.5) * k;
      ctx.fillStyle = 'rgba(0,144,255,0.95)';
      ctx.fillRect(px - 6, py, 13, 1.5);
      ctx.fillRect(px, py - 6, 1.5, 13);
      ctx.font = '11px system-ui';
      // per-frame attachment points (attachment_keyframes): where the point is held on this frame
      const source = asset.animations[asset.animations[anim]?.derived?.from ?? anim];
      const keyed = name => {
        let list = source?.attachments?.[dir]?.[name];
        const flip = !list && !!asset.mirror[dir];
        if (flip) list = source?.attachments?.[asset.mirror[dir]]?.[name];
        if (!list?.length) return undefined;
        const kf = [...list].reverse().find(f => f.frame <= frame) ?? list[0];
        return { x: flip ? 2 * asset.pivot.x - kf.x : kf.x, y: kf.y };
      };
      for (const [name, fixed] of Object.entries(draft.attachmentPoints)) {
        const held = keyed(name);
        const p = held ?? fixed;
        const ax = left + (p.x + 0.5) * k;
        const ay = top + (p.y + 0.5) * k;
        ctx.fillStyle = held ? 'rgba(200,60,220,0.95)' : 'rgba(47,170,90,0.95)';
        ctx.beginPath();
        ctx.arc(ax, ay, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillText(name, ax + 6, ay - 4);
      }
    }
  };
  useLayoutEffect(() => drawRef.current());

  if (data.error) return html`<p class="error-box">${data.error}</p>`;
  if (!d || !draft) return html`<p class="muted">Loading…</p>`;

  const set = d[stage] ?? {};
  const anims = Object.keys(set);
  const dirs = anim ? asset.directions.filter(x => set[anim]?.[x]) : [];

  const place = (mx, my) => {
    const el = scrollRef.current;
    if (!editable || !shown) return;
    const x = Math.floor((mx + el.scrollLeft - x0) / k);
    const y = Math.floor((my + el.scrollTop - y0) / k);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    setDraft(prev => {
      const next = JSON.parse(JSON.stringify(prev));
      if (tool === 'pivot') next.pivot = { x, y };
      else if (tool === 'baseline') next.baselineY = y;
      else if (pointName) next.attachmentPoints[pointName] = { x, y };
      return next;
    });
  };


  // --- markup -----------------------------------------------------------------
  const markKey = `${anim}/${dir}/${frame + 1}`;
  const brushSize = brush ?? Math.max(1, Math.round(Math.max(W, H) / 24));
  const isMarkTool = t => MARK_TOOLS.some(m => m[0] === t);
  const toSrc = (mx, my) => {
    const el = scrollRef.current;
    return { x: (mx + el.scrollLeft - x0) / k, y: (my + el.scrollTop - y0) / k };
  };
  const eventPoint = e => {
    const r = scrollRef.current.getBoundingClientRect();
    return toSrc(e.clientX - r.left, e.clientY - r.top);
  };
  const half = v => Math.round(v * 2) / 2;

  const pickTool = t => {
    if (lookOnly && isMarkTool(t)) return;
    if (notesOnly && LAYER_TOOLS.concat('pick').includes(t)) return;
    setHint(undefined);
    setViewTool(t);
    if (isMarkTool(t)) setPlaying(false);
    if (LAYER_TOOLS.includes(t) && stage !== 'raw' && Object.keys(d.raw).length) {
      setCandidate(undefined);
      pendingFrame.current = frame; // the same frame, raw
      setStage('raw');
      setHint('Masks and paint-overs go on raw frames: those are what edit_image changes.');
    }
  };
  pickToolRef.current = pickTool;

  const goTo = (at, st) => {
    const [a, dd, n] = at.split('/');
    const next = st ?? markup.stage ?? stage;
    setCandidate(undefined);
    setPlaying(false);
    if (next === stage && a === anim && dd === dir) setFrame(Number(n) - 1);
    else {
      pendingFrame.current = Number(n) - 1;
      if (next !== stage) setStage(next);
      setAnim(a);
      setDir(dd);
    }
  };

  const addMark = m => {
    const id = nextMarkId(markup.annotations);
    addedRef.current = id;
    setFocusMark(id);
    setMarkup(prev => ({ ...prev, stage: prev.stage ?? stage, annotations: [...prev.annotations, { ...m, id, at: markKey, note: '' }], changed: { ...prev.changed, annotations: true } }));
  };
  const setNote = (id, note) => setMarkup(prev => ({ ...prev, annotations: prev.annotations.map(a => (a.id === id ? { ...a, note } : a)), changed: { ...prev.changed, annotations: true } }));
  const removeMark = id =>
    setMarkup(prev => {
      const annotations = prev.annotations.filter(a => a.id !== id);
      return { ...prev, annotations, stage: annotations.length ? prev.stage : undefined, changed: { ...prev.changed, annotations: true } };
    });

  /** The mask or paint layer for the frame on screen, made (or moved here) if need be */
  const layerFor = kind => {
    if (stage !== 'raw' || !shown || candidate) {
      setHint('Masks and paint-overs go on raw frames: switch to raw.');
      return undefined;
    }
    let layer = markup[kind];
    if (layer && layer.at === markKey) return layer;
    const what = kind === 'mask' ? 'mask' : 'paint-over';
    if (layer && !layerEmpty(layer.canvas) && !confirm(`Your ${what} is on ${layer.at}. Move it to this frame? The one on ${layer.at} is cleared.`)) return undefined;
    layer = { at: markKey, canvas: makeLayer(shown.naturalWidth, shown.naturalHeight) };
    setMarkup(m => ({ ...m, [kind]: layer, changed: { ...m.changed, [kind]: true } }));
    return layer;
  };
  const touched = kind => setMarkup(m => (m.changed[kind] ? m : { ...m, changed: { ...m.changed, [kind]: true } }));
  const clearLayer = kind => setMarkup(m => ({ ...m, [kind]: null, changed: { ...m.changed, [kind]: true } }));

  const pickColour = p => {
    const c = makeLayer(1, 1).getContext('2d', { willReadFrequently: true });
    const at = [Math.floor(p.x), Math.floor(p.y)];
    let px;
    const paint = markup.paint?.at === markKey ? markup.paint.canvas : undefined;
    if (paint) px = paint.getContext('2d').getImageData(at[0], at[1], 1, 1).data;
    if (!px || px[3] < 8) {
      c.drawImage(shown, -at[0], -at[1]);
      px = c.getImageData(0, 0, 1, 1).data;
    }
    if (px[3] < 8) return setHint('That pixel is transparent: nothing to pick.');
    setPaintColour(`#${[px[0], px[1], px[2]].map(v => v.toString(16).padStart(2, '0')).join('')}`);
    setViewTool('paint');
  };

  const startMark = (e, mx, my) => {
    if (candidate || !shown || lookOnly) return;
    const p = toSrc(mx, my);
    const inside = p.x >= 0 && p.y >= 0 && p.x < shown.naturalWidth && p.y < shown.naturalHeight;
    if (NOTE_TOOLS.includes(viewTool)) {
      if (!inside) return;
      if (markup.stage && markup.stage !== stage && markup.annotations.length) {
        return setHint(`Your marks are on the ${markup.stage === 'raw' ? 'raw' : 'normalised'} frames: switch back to add more.`);
      }
      if (viewTool === 'pin') return addMark({ type: 'pin', x: Math.floor(p.x), y: Math.floor(p.y) });
      gestureRef.current = { tool: viewTool, start: p, points: [[half(p.x), half(p.y)]] };
    } else if (LAYER_TOOLS.includes(viewTool)) {
      const layer = layerFor(viewTool);
      if (!layer) return;
      touched(viewTool);
      const opts = { erase: erase || e.altKey, hard: !!d.pixel && viewTool === 'paint' };
      const colour = viewTool === 'mask' ? MASK_COLOUR : paintColour;
      strokeLayer(layer.canvas, p, p, brushSize, colour, opts);
      gestureRef.current = { tool: viewTool, layer, last: p, opts, colour };
    } else if (viewTool === 'pick') {
      if (inside) pickColour(p);
      return;
    } else return;
    scrollRef.current.setPointerCapture(e.pointerId);
    drawRef.current();
  };
  const moveMark = e => {
    const g = gestureRef.current;
    if (!g) return;
    const p = eventPoint(e);
    if (g.layer) {
      strokeLayer(g.layer.canvas, g.last, p, brushSize, g.colour, g.opts);
      g.last = p;
    } else if (g.tool === 'box') {
      const x = Math.floor(Math.min(g.start.x, p.x));
      const y = Math.floor(Math.min(g.start.y, p.y));
      g.mark = { type: 'box', rect: { x, y, width: Math.max(1, Math.ceil(Math.max(g.start.x, p.x)) - x), height: Math.max(1, Math.ceil(Math.max(g.start.y, p.y)) - y) } };
    } else if (g.tool === 'stroke') {
      g.points.push([half(p.x), half(p.y)]);
      g.mark = { type: 'stroke', points: g.points, arrow };
    }
    drawRef.current();
  };
  const endMark = () => {
    const g = gestureRef.current;
    gestureRef.current = undefined;
    if (!g) return;
    if (g.tool === 'box' && g.mark && g.mark.rect.width * g.mark.rect.height >= 2) addMark({ type: 'box', rect: g.mark.rect });
    if (g.tool === 'stroke') {
      const points = simplifyPoints(g.points);
      if (points.length >= 2) addMark({ type: 'stroke', points, arrow });
    }
    drawRef.current();
  };

  /** The mask and paint-over as the markup route takes them: only what changed; null removes */
  const layersBody = () => {
    const out = {};
    for (const [kind, field] of [
      ['mask', 'mask'],
      ['paint', 'paintover'],
    ]) {
      if (!markup.changed[kind]) continue;
      const layer = markup[kind];
      if (!layer || layerEmpty(layer.canvas)) out[field] = null;
      else {
        out[field] = kind === 'mask' ? maskDataUrl(layer.canvas) : layer.canvas.toDataURL('image/png');
        out[`${field}At`] = layer.at;
      }
    }
    return out;
  };
  const hasMarkup = markup.annotations.length > 0 || !!markup.mask || !!markup.paint;
  const markedKeys = [...markup.annotations.map(a => a.at), markup.mask?.at, markup.paint?.at].filter(Boolean);
  const scopeDefault = () => {
    const parts = markedKeys.map(k => k.split('/'));
    const animation = parts[0]?.[0] ?? anim ?? '';
    const same = parts.filter(p => p[0] === animation);
    const dirsMarked = [...new Set(same.map(p => p[1]))];
    const nums = same.map(p => Number(p[2]));
    return { animation, directions: dirsMarked.length ? dirsMarked : dir ? [dir] : [], from: nums.length ? String(Math.min(...nums)) : '', to: nums.length ? String(Math.max(...nums)) : '' };
  };
  const scopeNow = scopeEdit ?? scopeDefault();
  const setScopeField = (key, value) => setScopeEdit({ ...scopeNow, [key]: value });

  const saveMarkup = async status => {
    setSaving(true);
    setError(undefined);
    setMessage(undefined);
    try {
      const t = target?.task?.task;
      if (t) {
        let rev = t.rev;
        if (t.status === 'review') {
          if (!markNote.trim()) throw new Error('Say what still needs changing: the note goes with the markup.');
          rev = (await api(`tasks/${t.id}/reopen`, { method: 'POST', body: { rev, text: markNote } })).rev;
        }
        await api(`tasks/${t.id}/markup`, { method: 'POST', body: { ...(markup.changed.annotations ? { annotations: markup.annotations } : {}), ...layersBody(), rev } });
        location.hash = `#/task/${t.id}`;
        return;
      }
      const r = target?.request;
      if (r) {
        await api(`requests/${r.id}`, { method: 'POST', body: r.kind === 'look' ? { note: markNote || undefined } : { annotations: markup.annotations, note: markNote || undefined } });
        onReviewed?.();
        setMessage(r.kind === 'look' ? 'Closed. Claude gets your note, if any.' : 'Sent to Claude. It picks your marks up with job_wait.');
        return;
      }
      const sc = scopeNow;
      const stageOf = markup.stage ?? (Object.keys(d.frames).length ? 'frames' : 'raw');
      const created = await api('tasks', {
        method: 'POST',
        body: {
          kind: taskKind,
          title: draftTask.title.trim() || (markup.annotations[0]?.note ? `${asset.id}: ${markup.annotations[0].note}` : `Changes to ${asset.id}`),
          assetId: asset.id,
          status,
          scope: {
            stage: stageOf,
            ...(sc.animation ? { animation: sc.animation } : {}),
            ...(sc.directions.length ? { directions: sc.directions } : {}),
            ...(sc.from ? { frames: [Number(sc.from), Number(sc.to || sc.from)] } : {}),
          },
          instructions: draftTask.instructions,
          annotations: markup.annotations,
        },
      });
      const layers = layersBody();
      if (Object.keys(layers).length) await api(`tasks/${created.id}/markup`, { method: 'POST', body: { ...layers, rev: created.rev } });
      location.hash = `#/task/${created.id}`;
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  // a reference or a mockup: what the boxes (and the mask) show, cut out into a new reference, free
  const isRef = asset && (asset.kind === 'reference' || asset.kind === 'scene');
  const boxes = markup.annotations.filter(a => a.type === 'box');
  const cutAt = boxes[0]?.at ?? markup.mask?.at;
  const cutBoxes = markup.stage === 'raw' || !boxes.length ? boxes.filter(b => b.at === cutAt) : [];
  const cutMask = markup.mask && markup.mask.at === cutAt && !layerEmpty(markup.mask.canvas) ? markup.mask : undefined;
  const taskKind = isRef ? (['reference', 'note'].includes(draftTask.kind) ? draftTask.kind : 'reference') : draftTask.kind;
  const cutOut = async () => {
    setSaving(true);
    setError(undefined);
    try {
      const res = await api(`assets/${asset.id}/extract`, {
        method: 'POST',
        body: {
          id: cut.id,
          ...(cut.description.trim() ? { description: cut.description.trim() } : {}),
          at: cutAt,
          regions: cutBoxes.map(b => ({ ...b.rect, ...(b.note ? { label: b.note } : {}) })),
          ...(cutMask ? { mask: maskDataUrl(cutMask.canvas) } : {}),
        },
      });
      location.hash = `#/asset/${res.assetId}`;
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const markupPanel = () => {
    const t = target?.task?.task;
    const r = target?.request;
    const swatches = style.data?.palette?.colours ?? [];
    const layerCard = (kind, label) => {
      const layer = markup[kind];
      return html`<div class="stack layer-box">
        <div class="row">
          <strong>${label}</strong>
          <span class="muted">${layer ? `raw ${layer.at}` : 'not painted'}</span>
          ${layer && layer.at !== markKey && html`<button class="link" onClick=${() => goTo(layer.at, 'raw')}>show</button>`}
          ${layer && html`<button class="link" onClick=${() => clearLayer(kind)}>remove</button>`}
        </div>
        ${kind === 'mask' &&
        html`<div class="row">
          ${[['sprite', 'Whole sprite'], ['invert', 'Invert'], ['all', 'All'], ['clear', 'Clear']].map(
            ([mode, l]) => html`<button disabled=${stage !== 'raw'} onClick=${() => {
              const lay = layerFor('mask');
              if (!lay) return;
              fillMask(lay.canvas, mode, shown);
              touched('mask');
              drawRef.current();
            }}>${l}</button>`
          )}
        </div>`}
        ${kind === 'paint' &&
        html`<div class="row swatches">
          ${swatches.slice(0, 48).map(c => html`<button class=${`swatch${c.toLowerCase() === paintColour.toLowerCase() ? ' on' : ''}`} style=${{ background: c }} title=${c} aria-label=${`Paint ${c}`} onClick=${() => (setPaintColour(c), setViewTool('paint'))}></button>`)}
          <input type="color" value=${paintColour} aria-label="Paint colour" onInput=${e => setPaintColour(e.target.value)} />
          <button class=${viewTool === 'pick' ? 'on' : ''} title="Pick a colour from the frame (I)" onClick=${() => pickTool('pick')}>Pick</button>
        </div>`}
        <label class="row" style="gap:6px">${kind === 'mask' ? 'overlay' : 'opacity'}
          <input type="range" min="0.1" max="1" step="0.05" value=${kind === 'mask' ? maskOpacity : paintOpacity} onInput=${e => (kind === 'mask' ? setMaskOpacity : setPaintOpacity)(Number(e.target.value))} />
        </label>
      </div>`;
    };
    return html`<div class="card stack markup">
      <h2>${r?.kind === 'look' ? 'Claude’s marks' : t ? 'Markup for the task' : r ? (r.status === 'pending' ? 'Point it out' : 'What you pointed at') : 'Markup'}</h2>
      ${t && html`<p class="muted" style="margin:0">For <a href=${`#/task/${t.id}`}>${t.title}</a> (${STATUS_LABEL[t.status]}).</p>`}
      ${!markup.annotations.length && !lookOnly && html`<p class="muted" style="margin:0">Pick Pin, Box or Arrow and mark the frame; each mark gets a number and a note.${notesOnly ? '' : ' Mask and Paint go on raw frames.'}</p>`}
      ${markup.stage && markup.annotations.length > 0 && markup.stage !== stage && html`<p class="muted" style="margin:0">The marks are on the ${markup.stage === 'raw' ? 'raw' : 'normalised'} frames.</p>`}
      ${markup.annotations.length > 0 &&
      html`<ol class="marks">
        ${markup.annotations.map(
          a => html`<li class=${focusMark === a.id ? 'on' : ''}>
            <button class="mark-id" title=${`Show ${a.at}`} onClick=${() => (setFocusMark(a.id), goTo(a.at))}>${a.id}</button>
            <div class="stack" style="gap:2px;flex:1">
              <span class="muted">${a.type} · ${a.at}</span>
              ${lookOnly
                ? html`<span>${a.note}</span>`
                : html`<input type="text" data-mark=${a.id} value=${a.note} placeholder="what about it" onFocus=${() => setFocusMark(a.id)} onKeyDown=${e => (e.key === 'Enter' || e.key === 'Escape') && e.target.blur()} onInput=${e => setNote(a.id, e.target.value)} />`}
            </div>
            ${!lookOnly && html`<button class="icon" title="Remove this mark" aria-label=${`Remove mark ${a.id}`} onClick=${() => removeMark(a.id)}>×</button>`}
          </li>`
        )}
      </ol>`}
      ${!notesOnly && !lookOnly && (markup.mask || viewTool === 'mask') && layerCard('mask', 'Mask: what may change')}
      ${!notesOnly && !lookOnly && (markup.paint || viewTool === 'paint' || viewTool === 'pick') && layerCard('paint', 'Paint-over')}
      ${!t && !r &&
      isRef &&
      hasMarkup &&
      html`<fieldset class="stack">
        <legend>Cut out into a new reference</legend>
        ${cutBoxes.length || cutMask
          ? html`<p class="muted" style="margin:0">Free. ${cutBoxes.length ? `${cutBoxes.length} box${cutBoxes.length > 1 ? 'es' : ''}, each one image named by its note` : 'The masked area'}${cutBoxes.length && cutMask ? ', limited to the mask' : ''}, from raw ${cutAt}.${boxes.length > cutBoxes.length ? ' Boxes on other frames are left out.' : ''} For variations, a turnaround or poses, queue a reference task below instead, or from the new reference.</p>`
          : html`<p class="warn-text" style="margin:0">Draw the boxes on the raw image (or paint a mask) to cut them out.</p>`}
        <div class="row">
          <label class="row" style="gap:6px">id <input type="text" style="width:160px" value=${cut.id} placeholder="trees" onInput=${e => setCut({ ...cut, id: e.target.value.trim().toLowerCase() })} /></label>
        </div>
        <input type="text" value=${cut.description} placeholder="what it shows (Claude draws from this)" onInput=${e => setCut({ ...cut, description: e.target.value })} />
        <div class="row">
          <button disabled=${saving || !(cutBoxes.length || cutMask) || !/^[a-z0-9][a-z0-9-_]*$/.test(cut.id)} onClick=${cutOut}>Cut out</button>
        </div>
      </fieldset>`}
      ${!t && !r &&
      hasMarkup &&
      html`<fieldset class="stack">
        <legend>New task</legend>
        <div class="row">
          <label class="row" style="gap:6px">kind
            <select value=${taskKind} onChange=${e => setDraftTask({ ...draftTask, kind: e.target.value })}>
              ${(isRef ? ['reference', 'note'] : ['edit', 'regenerate', 'animate', 'note']).map(k2 => html`<option value=${k2}>${k2}</option>`)}
            </select>
          </label>
          <label class="row" style="gap:6px">animation <input type="text" style="width:100px" value=${scopeNow.animation} onInput=${e => setScopeField('animation', e.target.value.trim())} /></label>
        </div>
        <div class="row">
          <span class="muted">directions</span>
          ${asset.directions.map(
            x => html`<label class="row" style="gap:3px"><input type="checkbox" checked=${scopeNow.directions.includes(x)} onChange=${() => setScopeField('directions', scopeNow.directions.includes(x) ? scopeNow.directions.filter(y => y !== x) : [...scopeNow.directions, x])} />${x}</label>`
          )}
        </div>
        <label class="row" style="gap:6px">frames
          <input type="number" min="1" style="width:60px" value=${scopeNow.from} placeholder="all" aria-label="First frame" onInput=${e => setScopeField('from', e.target.value)} />–
          <input type="number" min="1" style="width:60px" value=${scopeNow.to} aria-label="Last frame" onInput=${e => setScopeField('to', e.target.value)} />
        </label>
        <input type="text" value=${draftTask.title} placeholder="title (default: the first note)" onInput=${e => setDraftTask({ ...draftTask, title: e.target.value })} />
        <textarea rows="3" value=${draftTask.instructions} placeholder=${isRef ? 'What to make from what you marked: "four variations of each tree", "this character from the front, side and back, and running"' : 'What to change, in words: the marks show where'} onInput=${e => setDraftTask({ ...draftTask, instructions: e.target.value })} />
        <div class="row">
          <button class="primary" disabled=${saving} onClick=${() => saveMarkup('queued')}>Queue it</button>
          <button disabled=${saving} onClick=${() => saveMarkup('draft')}>Save as draft</button>
          <button class="link" disabled=${saving} onClick=${() => (setMarkup(emptyMarkup()), setScopeEdit(undefined))}>Discard</button>
        </div>
      </fieldset>`}
      ${(t || r) &&
      html`<div class="stack">
        ${(t?.status === 'review' || r?.status === 'pending') &&
        html`<textarea rows="2" value=${markNote} onInput=${e => setMarkNote(e.target.value)} placeholder=${t ? 'What still needs changing (goes with the markup)' : lookOnly ? 'A note back to Claude (optional)' : 'A note for Claude (optional)'} />`}
        <div class="row">
          ${t &&
          html`<button class="primary" disabled=${saving} onClick=${() => saveMarkup()}>${t.status === 'review' ? 'Reopen with this markup' : 'Save to the task'}</button>
            <a href=${`#/task/${t.id}`}>Back to the task</a>`}
          ${r &&
          r.status === 'pending' &&
          html`<button class="primary" disabled=${saving} onClick=${() => saveMarkup()}>${lookOnly ? 'Got it' : 'Send to Claude'}</button>
            <button class="danger" disabled=${saving} onClick=${async () => (await api(`requests/${r.id}/cancel`, { method: 'POST', body: {} }), onReviewed?.())}>${lookOnly ? 'Dismiss' : 'Cancel'}</button>`}
        </div>
      </div>`}
    </div>`;
  };

  const viewCandidate = (gi, fi) => {
    setCandidate({ gi, fi });
    viewerRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const viewing = candidate && d.candidates?.[candidate.gi];

  const toggleContact = i => {
    setDraft(prev => {
      const next = JSON.parse(JSON.stringify(prev));
      const s = (next.animations[anim] ??= { contacts: [] });
      s.contacts = s.contacts?.includes(i) ? s.contacts.filter(c => c !== i) : [...(s.contacts ?? []), i].sort((a, b) => a - b);
      return next;
    });
  };

  const setSpec = (key, value) =>
    setDraft(prev => {
      const next = JSON.parse(JSON.stringify(prev));
      next.animations[anim] = { ...(next.animations[anim] ?? {}), [key]: value };
      return next;
    });

  const removePoint = name =>
    setDraft(prev => {
      const next = JSON.parse(JSON.stringify(prev));
      delete next.attachmentPoints[name];
      return next;
    });

  const run = async (label, fn) => {
    setError(undefined);
    setMessage(undefined);
    try {
      const r = await fn();
      setMessage(label);
      return r;
    } catch (e) {
      setError(e.message);
    }
  };

  const geometryPatch = () => {
    const removed = Object.keys(asset.attachmentPoints).filter(n => !(n in draft.attachmentPoints));
    return {
      pivot: draft.pivot,
      baselineY: draft.baselineY,
      attachmentPoints: { ...draft.attachmentPoints, ...Object.fromEntries(removed.map(n => [n, null])) },
    };
  };

  const save = () =>
    run('Saved.', async () => {
      const animations = Object.fromEntries(
        Object.entries(draft.animations).map(([k, v]) => [k, { fps: Number(v.fps), mode: v.mode, contacts: v.contacts?.length ? v.contacts : null }])
      );
      await api(`assets/${assetId}`, { method: 'PATCH', body: { ...geometryPatch(), animations } });
      await data.reload();
    });

  const decide = decision =>
    run('Review submitted. Claude will pick it up with job_wait.', async () => {
      const g = geometryPatch();
      const done = await api(`requests/${review.id}`, {
        method: 'POST',
        body: {
          decision,
          notes: notes || undefined,
          pivot: g.pivot,
          baselineY: g.baselineY,
          attachmentPoints: draft.attachmentPoints,
        },
      });
      await data.reload();
      onReviewed?.();
      return done;
    }).then(done => {
      // no conversation was waiting: the notes went to the queue instead
      if (done?.result?.task) {
        setMessage(html`No conversation is waiting for this review any more, so your notes are queued as <a href=${`#/task/${done.result.task}`}>a task</a> for Claude's next run.`);
      }
    });

  const geometryDirty =
    draft.pivot.x !== asset.pivot.x ||
    draft.pivot.y !== asset.pivot.y ||
    draft.baselineY !== asset.baselineY ||
    JSON.stringify(draft.attachmentPoints) !== JSON.stringify(asset.attachmentPoints);

  return html`
    ${!review &&
    html`<div class="row" style="justify-content:space-between;margin-bottom:12px">
      <div class="row">
        <a class="back" href="#/assets" title="Back to assets" aria-label="Back to assets">‹</a>
        <h1 style="margin:0">${asset.id}</h1>
      </div>
      <div class="row">
        <a
          class="button"
          title="Ask Claude for a change to what you're looking at: it waits in the queue"
          href=${`#/task/new?${new URLSearchParams({ asset: asset.id, stage: stage ?? 'frames', ...(isRef ? { kind: 'reference' } : {}), ...(anim ? { anim } : {}), ...(dir ? { dir } : {}), ...(!playing && images.length > 1 ? { frame: String(frame + 1) } : {}) })}`}
        >New task</a>
        ${asset.kind === 'reference' && html`<a class="button" title="A new asset drawn from this reference: the brief, with it picked" href=${`#/new-asset?${new URLSearchParams({ ref: `ref:${asset.id}` })}`}>New asset from this</a>`}
        ${asset.kind === 'character' && html`<a class="button" title="Drag the skeleton's joints, or edit a motion's keyframes" href=${`#/rig/${encodeURIComponent(asset.id)}`}>Edit joints</a>`}
        ${!isRef && html`<a class="button" title="The asset's 3D model: fit, front, every direction, the box editor" href=${`#/model/${encodeURIComponent(asset.id)}`}>Model</a>`}
        ${d.export?.exported && asset.kind !== 'tileset' && html`<a class="button" title="The last export played through content-manager, texture-atlas and sprite, as the game will" href=${`#/export/${encodeURIComponent(asset.id)}`}>Export preview</a>`}
        <a href=${`#/history/${encodeURIComponent(asset.id)}`}>History</a>
        ${asset.kind !== 'reference' && html`<span class=${`pill ${asset.status}`}>${asset.status}</span>`}
      </div>
    </div>`}
    <p class="muted" style="margin-top:0">${asset.description} · ${asset.canvas.width}×${asset.canvas.height} · ${asset.kind}</p>
    ${d.export?.stale &&
    html`<p class="notice">Changed since it was exported on ${fmtTime(d.export.exportedAt)} (${d.export.changesSince.join('; ')}). Export it again to update the game.</p>`}
    ${asset.reviewNotes && html`<p>Last review: ${asset.reviewNotes}</p>`}
    ${!review && !target?.request && html`<${ReferencesCard} d=${d} library=${library.data} onChange=${data.reload} />`}
    ${!review && !target?.request && !isRef && html`<${ModelCard} assetId=${asset.id} />`}
    <div class=${`editor${d.pixel ? ' crisp' : ''}`}>
      <div class="stack">
        <div class="card">
          <div class="row">
            <span class="seg">
              ${['frames', 'raw'].map(
                s => html`<button class=${stage === s && !candidate ? 'on' : ''} disabled=${!Object.keys(d[s]).length} onClick=${() => (setCandidate(undefined), setStage(s))}>${s === 'frames' ? 'normalised' : 'raw'}</button>`
              )}
            </span>
            <select value=${anim} onChange=${e => (setCandidate(undefined), setAnim(e.target.value))}>${anims.map(a => html`<option value=${a}>${a}</option>`)}</select>
            <select value=${dir} onChange=${e => (setCandidate(undefined), setDir(e.target.value))}>
              ${dirs.map(x => html`<option value=${x}>${x}${asset.mirror[x] ? ` (⇋${asset.mirror[x]})` : ''}</option>`)}
            </select>
            <button onClick=${() => setPlaying(p => !p)}>${playing ? 'Pause' : 'Play'}</button>
            <label class="row" style="gap:4px"><input type="checkbox" checked=${onion} onChange=${e => setOnion(e.target.checked)} /> onion skin</label>
          </div>
          <div class="row" style="margin-top:8px">
            <span class="seg">
              ${[
                ['place', 'Place', 'Click to place the pivot, baseline or point (V)'],
                ['pan', 'Pan', 'Drag to move around (H, or hold Space)'],
                ['zoom', 'Zoom', 'Click to zoom in, Alt- or Shift-click to zoom out (Z)'],
              ].filter(([t]) => t !== 'place' || !target?.request).map(([t, label, title]) => html`<button class=${viewTool === t ? 'on' : ''} title=${title} onClick=${() => setViewTool(t)}>${label}</button>`)}
            </span>
            <${ZoomControls} pz=${pz} pixel=${d.pixel} pctTitle="Zoom, relative to the asset canvas" fitTitle="Fit the frame in the viewer" />
          </div>
          ${!lookOnly &&
          html`<div class="row" style="margin-top:8px">
            <span class="seg" aria-label="Mark up">
              ${MARK_TOOLS.filter(([t]) => !notesOnly || NOTE_TOOLS.includes(t)).map(
                ([t, label, tip]) => html`<button class=${viewTool === t ? 'on' : ''} title=${tip} disabled=${!!candidate} onClick=${() => pickTool(t)}>${label}</button>`
              )}
            </span>
            ${viewTool === 'stroke' && html`<label class="row" style="gap:4px"><input type="checkbox" checked=${arrow} onChange=${e => setArrow(e.target.checked)} /> arrowhead</label>`}
            ${LAYER_TOOLS.includes(viewTool) &&
            html`<label class="row" style="gap:4px">brush
                <input type="range" min="1" max=${Math.max(8, Math.round(Math.max(W, H) / 3))} value=${brushSize} onInput=${e => setBrush(Number(e.target.value))} />${brushSize}px
              </label>
              <button class=${erase || altHeld ? 'on' : ''} title="Erase (E toggles; or hold Alt)" onClick=${() => setErase(x => !x)}>Erase</button>`}
          </div>`}
          ${hint && html`<p class="muted" style="margin:6px 0 0">${hint}</p>`}
          ${viewing &&
          html`<div class="row viewing">
            <span>Viewing candidate ${candidate.fi + 1} of ${viewing.files.length} from <span class="mono">${viewing.genId}</span>${candImg ? ` · ${candImg.naturalWidth}×${candImg.naturalHeight}` : ''}</span>
            <button onClick=${() => setCandidate(undefined)}>Back to frames</button>
          </div>`}
          <div class="viewer" ref=${viewerRef}>
            <div
              class="viewer-scroll"
              ref=${scrollRef}
              style=${{ cursor: pz.cursor(viewTool, isMarkTool(viewTool) ? (viewTool === 'pick' ? 'copy' : 'crosshair') : editable ? 'crosshair' : 'default') }}
              onScroll=${() => drawRef.current()}
              onPointerDown=${e => pz.pointerDown(e, viewTool, (mx, my) => (viewTool === 'place' ? place(mx, my) : startMark(e, mx, my)))}
              onPointerMove=${e => (pz.pointerMove(e), moveMark(e))}
              onPointerUp=${() => (pz.endDrag(), endMark())}
              onPointerCancel=${() => (pz.endDrag(), endMark())}
              onMouseDown=${e => e.button === 1 && e.preventDefault()}
            >
              <div style=${{ width: `${pz.sizerW}px`, height: `${pz.sizerH}px` }}></div>
            </div>
            <canvas ref=${canvasRef}></canvas>
            ${!shown && html`<p class="muted empty">${candidate ? 'Loading…' : 'No frames here yet.'}</p>`}
          </div>
          <div class="strip">
            ${urls.map(
              (src, i) => html`<div class=${`f ${i === frame && !candidate ? 'cur' : ''} ${spec?.contacts?.includes(i) ? 'contact' : ''}`} onClick=${() => (setCandidate(undefined), setPlaying(false), setFrame(i))}>
                <img class="pix checker" src=${src} alt="" />
                <span>${i + 1}</span>
                ${editable && html`<label style="display:block"><input type="checkbox" checked=${spec?.contacts?.includes(i)} onClick=${e => (e.stopPropagation(), toggleContact(i))} /> contact</label>`}
              </div>`
            )}
          </div>
        </div>
        ${d.candidates?.length > 0 &&
        html`<div class="card">
          <h2>Candidates</h2>
          <p class="muted" style="margin-top:0">Click one to view it in the preview.</p>
          ${d.candidates.map(
            (c, gi) => html`<div style="margin-bottom:8px">
              <div class="muted">${c.genId} → ${c.target.animation ?? ''}/${c.target.direction ?? ''}</div>
              <div class="row" style="gap:6px">
                ${c.files.map(
                  (f, fi) => html`<button
                    class=${`cand-thumb${candidate?.gi === gi && candidate?.fi === fi ? ' sel' : ''}`}
                    title=${`View candidate ${fi + 1} in the preview`}
                    onClick=${() => viewCandidate(gi, fi)}
                  >
                    <img class="pix checker" src=${f} alt=${`Candidate ${fi + 1}`} />
                  </button>`
                )}
              </div>
            </div>`
          )}
        </div>`}
      </div>
      <div class="stack">
        ${(target || hasMarkup || isMarkTool(viewTool)) && markupPanel()}
        ${review &&
        html`<div class="card stack">
          <h2>Your review</h2>
          <textarea value=${notes} onInput=${e => setNotes(e.target.value)} placeholder="Notes for Claude (what to change, what works)" />
          <div class="row">
            <button class="primary" onClick=${() => decide('approved')}>Approve</button>
            <button onClick=${() => decide('changes')}>Request changes</button>
            <button class="danger" onClick=${() => decide('rejected')}>Reject</button>
          </div>
          <p class="muted" style="margin:0">Pivot, baseline and attachment point edits are applied with your decision (frames are re-normalised if needed).</p>
        </div>`}
        ${!target?.request && asset.kind !== 'reference' && html`<div class="card stack">
          <h2>Geometry</h2>
          ${!editable && html`<p class="muted" style="margin:0">Switch to normalised frames to edit.</p>`}
          <span class="seg">
            ${['pivot', 'baseline', 'point'].map(t => html`<button class=${tool === t ? 'on' : ''} onClick=${() => (setTool(t), setViewTool('place'))}>${t}</button>`)}
          </span>
          ${tool === 'point' &&
          html`<label class="row">name <input type="text" value=${pointName} onInput=${e => setPointName(e.target.value.trim())} /></label>`}
          <dl class="kv">
            <dt>pivot</dt><dd>${draft.pivot.x}, ${draft.pivot.y}</dd>
            <dt>baseline</dt><dd>${draft.baselineY}</dd>
            ${Object.entries(draft.attachmentPoints).map(
              ([n, p]) => html`<dt>${n}</dt><dd>${p.x}, ${p.y} <a href="javascript:void 0" onClick=${() => removePoint(n)}>remove</a></dd>`
            )}
          </dl>
          <p class="muted" style="margin:0">With the Place tool (V), click the frame to place the selected item. Blue cross = pivot (sprite origin), red line = baseline.</p>
        </div>`}
        ${spec && !target?.request && asset.kind !== 'reference' &&
        html`<div class="card stack">
          <h2>Animation: ${anim}</h2>
          <label class="row">fps <input type="number" min="1" max="60" value=${spec.fps} onInput=${e => setSpec('fps', Number(e.target.value))} style="width:80px" /></label>
          <label class="row">
            mode
            <select value=${spec.mode} onChange=${e => setSpec('mode', e.target.value)}>
              ${['repeat', 'play-once-and-stop', 'play-once-and-reset'].map(m => html`<option value=${m}>${m}</option>`)}
            </select>
          </label>
          <div class="muted">contacts: ${spec.contacts?.length ? spec.contacts.join(', ') : 'none'} (tick frames in the strip)</div>
        </div>`}
        ${!target?.request && asset.kind === 'reference' && (message || error) && html`<div class="card stack">
          ${message && html`<div class="muted">${message}</div>`}
          ${error && html`<div class="error-box">${error}</div>`}
        </div>`}
        ${!target?.request && asset.kind !== 'reference' && html`<div class="card stack">
          <div class="row">
            ${!review && html`<button class="primary" onClick=${save}>Save</button>`}
            <button
              disabled=${geometryDirty}
              title=${geometryDirty ? 'Save first' : ''}
              onClick=${() => run('Re-normalised.', async () => (await api(`assets/${assetId}/normalise`, { method: 'POST', body: {} }), await data.reload()))}
            >
              Re-normalise
            </button>
            <button onClick=${() => run('QA done.', async () => setQa(await api(`assets/${assetId}/qa`)))}>Run QA</button>
          </div>
          ${!review &&
          html`<div class="row">
            <button onClick=${() => run('Approved.', async () => (await api(`assets/${assetId}`, { method: 'PATCH', body: { status: 'approved' } }), await data.reload()))}>
              Mark approved
            </button>
            <button onClick=${() => run('Back to draft.', async () => (await api(`assets/${assetId}`, { method: 'PATCH', body: { status: 'draft' } }), await data.reload()))}>
              Mark draft
            </button>
          </div>`}
          ${message && html`<div class="muted">${message}</div>`}
          ${error && html`<div class="error-box">${error}</div>`}
          ${qa &&
          html`<div>
            <div class="row"><strong>QA</strong><span class=${`pill ${qa.status}`}>${qa.status}</span></div>
            <ul class="issues">${qa.issues.map(i => html`<li class=${i.level}>${i.where}: ${i.message}</li>`)}</ul>
            ${!qa.issues.length && html`<p class="muted">No issues.</p>`}
          </div>`}
        </div>`}
        ${target?.request && message && html`<div class="muted">${message}</div>`}
        ${target?.request && error && html`<div class="error-box">${error}</div>`}
      </div>
    </div>
  `;
}

render(html`<${App} />`, document.getElementById('app'));
