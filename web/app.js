// Atelier companion web app. Preact + htm, served without a build step.
import { h, render } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import htm from 'htm';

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

const fmtUsd = n => `$${(n ?? 0).toFixed(2)}`;
const fmtTime = t => (t ? new Date(t).toLocaleString() : '');
const unitsText = units =>
  Object.entries(units ?? {})
    .map(([k, v]) => `${Math.round(v * 1000) / 1000} ${k}`)
    .join(' · ') || 'nothing yet';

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
  else if (page === 'asset') body = html`<${AssetPage} id=${route[1]} key=${route[1]} />`;
  else if (page === 'history') body = html`<${History} assetId=${route[1]} key=${route[1]} />`;
  else if (page === 'style') body = html`<${StyleGuide} />`;
  else if (page === 'request') body = html`<${RequestPage} id=${route[1]} key=${route[1]} onDone=${status.reload} />`;
  else if (page === 'queue') body = html`<${Queue} />`;
  else if (page === 'task') body = html`<${TaskPage} id=${route[1]} key=${location.hash} onChange=${status.reload} />`;
  else body = html`<p>Not found</p>`;
  const waiting = status.data?.tasks?.waiting ?? 0;
  const open = (status.data?.openRequests ?? 0) + waiting;
  const queued = status.data?.tasks?.queued ?? 0;
  const nav = (href, label, extra) =>
    html`<a href=${href} class=${(href === '#/' ? page === '' : `#/${page}` === href) ? 'active' : ''}>${label}${extra}</a>`;
  return html`
    <header class="top">
      <span class="brand">Atelier</span>
      <${ProjectSwitcher} instances=${instances.data} name=${name} />
      <nav>
        ${nav('#/', 'Dashboard')} ${nav('#/inbox', 'Inbox', open ? html`<span class="badge">${open}</span>` : null)}
        ${nav('#/queue', 'Queue', queued ? html`<span class="badge quiet" title="Queued for Claude">${queued}</span>` : null)}
        ${nav('#/assets', 'Assets')} ${nav('#/style', 'Style guide')} ${nav('#/history', 'History')}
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

const fmtAmount = (unit, n) => (unit === 'usd' ? fmtUsd(n) : `${Math.round(n * 100) / 100} ${unit}`);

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
      ${balance.data && !balance.data.length && html`<p class="muted">No provider keys are set.</p>`}
      ${(balance.data ?? []).map(
        b => html`<div class="balance">
          <div class="balance-head">
            <strong>${b.provider}</strong>
            ${b.plan && html`<span class="muted">${b.plan}</span>`}
            ${b.url && html`<a class="muted" href=${b.url} target="_blank" rel="noreferrer">account</a>`}
          </div>
          ${b.error && html`<p class="error-box">${b.error}</p>`}
          ${(b.meters ?? []).map(m => {
            const pct = m.total ? Math.max(0, Math.min(100, (m.remaining / m.total) * 100)) : undefined;
            return html`<div class="meter">
              <div class="bar" title=${pct != null ? `${Math.round(pct)}% left` : ''}>
                <div class=${`fill${pct != null && pct < 15 ? ' low' : ''}${m.estimate ? ' estimate' : ''}`} style=${`width:${pct ?? 100}%`}></div>
              </div>
              <div class="muted">
                ${fmtAmount(m.unit, m.remaining)} ${m.total != null ? `of ${fmtAmount(m.unit, m.total)} ` : ''}left
                ${m.resetsAt && ` · renews ${new Date(m.resetsAt).toLocaleDateString()}`}
                ${m.estimate && html` · <span title=${m.estimate}>estimate</span>`}
              </div>
            </div>`;
          })}
          ${b.note && html`<div class="muted" style="font-size:12px">${b.note}</div>`}
        </div>`
      )}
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

function Assets() {
  const assets = useApi('assets', { interval: 10000 });
  if (assets.error) return html`<p class="error-box">${assets.error}</p>`;
  return html`
    <h1>Assets</h1>
    <div class="thumbs">
      ${(assets.data ?? []).map(
        a => html`<a class="thumb" href=${`#/asset/${a.id}`}>
          <div class=${`img checker${a.pixel ? ' crisp' : ''}`}>${a.thumbnail ? html`<img src=${a.thumbnail} alt="" />` : html`<span class="muted">no frames</span>`}</div>
          <div class="row" style="justify-content:space-between;margin-top:6px">
            <strong>${a.id}</strong><span class=${`pill ${a.status}`}>${a.status}</span>
          </div>
          <div class="muted">${a.canvas.width}×${a.canvas.height} · ${a.animations.length} anim · ${a.directions.length} dir</div>
          ${a.export?.stale && html`<div class="stale" title=${a.export.changesSince.join('\n')}>changed since export</div>`}
        </a>`
      )}
    </div>
  `;
}

function AssetPage({ id }) {
  return html`<${AssetEditor} assetId=${id} />`;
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
function runPrompt(ids, budget) {
  const which = ids.length ? `the queued tasks ${ids.join(', ')}` : 'the queued tasks';
  return `Using Atelier, complete ${which}${budget ? ` within a budget of $${budget}` : ''}.`;
}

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
      ${!queued.length && html`<p class="muted">Nothing queued. Write a task here or with New task on an asset, then queue it. Claude does them in a later conversation.</p>`}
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

/** The editable part of a task: what you ask for. Claude never rewrites it. */
function TaskForm({ initial, assets, others, onSave, saving, isNew, status }) {
  const [f, setF] = useState(initial);
  const asset = useApi(f.assetId ? `assets/${encodeURIComponent(f.assetId)}` : null);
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
          ${t.status === 'review' &&
          html`<div class="stack">
            <div class="row">
              <button class="primary" disabled=${saving} onClick=${() => post('accept', 'Accepted.')}>Accept</button>
              <button disabled=${saving || !reply.trim()} title=${reply.trim() ? '' : 'Write what still needs changing below'} onClick=${() => post('reopen', 'Reopened: back in the queue.', { text: reply }).then(() => setReply(''))}>
                Reopen with note
              </button>
            </div>
          </div>`}
        </div>`}
        ${!isNew && v.frames.length > 0 &&
        html`<div class="card stack">
          <h2>${v.frames.some(p => p.before.length) ? 'Before and after' : 'Frames in scope'}</h2>
          ${v.frames.slice(0, 8).map(p => html`<${FramePair} pair=${p} pixel=${pixel} />`)}
          ${v.frames.length > 8 && html`<div class="muted">and ${v.frames.length - 8} more</div>`}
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
          ${(v.files.mask || v.files.paintover) &&
          html`<div class="row">
            ${v.files.mask && html`<figure class="ref"><img class="checker" src=${v.files.mask} alt="mask" /><figcaption class="muted">mask</figcaption></figure>`}
            ${v.files.paintover && html`<figure class="ref"><img class="checker" src=${v.files.paintover} alt="paint-over" /><figcaption class="muted">paint-over</figcaption></figure>`}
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
          ? html`<${PoseEditor} req=${r} disabled=${finished} onSubmitted=${() => (req.reload(), onDone?.())} />`
        : html`<${AssetEditor} assetId=${r.assetId} review=${finished ? undefined : r} onReviewed=${() => (req.reload(), onDone?.())} />`}
  `;
}

function Gallery({ req, disabled, onSubmitted }) {
  const [sel, setSel] = useState(req.result?.index ?? null);
  const [note, setNote] = useState('');
  const [error, setError] = useState();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const onKey = e => {
      const n = Number(e.key);
      if (!disabled && n >= 1 && n <= req.candidates.length && e.target.tagName !== 'TEXTAREA') setSel(n);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [disabled, req.candidates.length]);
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
    <div class="gallery">
      ${req.candidates.map(
        (src, i) => html`<div class=${`cand ${sel === i + 1 ? 'sel' : ''}`} onClick=${() => !disabled && setSel(i + 1)}>
          <img class="pix checker" src=${src} alt=${`candidate ${i + 1}`} />
          <div>${i + 1}</div>
        </div>`
      )}
    </div>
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
    if (!req.mask || !maskRef.current) return;
    loadImages([req.mask]).then(([m]) => {
      if (!m) return;
      const ctx = maskRef.current.getContext('2d');
      const tmp = document.createElement('canvas');
      tmp.width = width;
      tmp.height = height;
      const t = tmp.getContext('2d');
      t.drawImage(m, 0, 0);
      const data = t.getImageData(0, 0, width, height);
      for (let i = 0; i < data.data.length; i += 4) {
        const on = data.data[i] > 127;
        data.data[i] = 255;
        data.data[i + 1] = 45;
        data.data[i + 2] = 111;
        data.data[i + 3] = on ? 255 : 0;
      }
      ctx.putImageData(data, 0, 0);
    });
  }, [req.mask]);

  const toPixel = e => {
    const rect = maskRef.current.getBoundingClientRect();
    return { x: ((e.clientX - rect.left) / rect.width) * width, y: ((e.clientY - rect.top) / rect.height) * height };
  };

  const dab = (ctx, p) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, brush / 2, 0, Math.PI * 2);
    ctx.fill();
  };

  const paint = e => {
    if (disabled || !(e.buttons & 1)) return;
    const ctx = maskRef.current.getContext('2d');
    ctx.globalCompositeOperation = erase || e.altKey ? 'destination-out' : 'source-over';
    ctx.fillStyle = MASK_COLOUR;
    const p = toPixel(e);
    const from = last.current ?? p;
    const steps = Math.max(1, Math.ceil(Math.hypot(p.x - from.x, p.y - from.y) / Math.max(0.5, brush / 4)));
    for (let i = 1; i <= steps; i++) dab(ctx, { x: from.x + ((p.x - from.x) * i) / steps, y: from.y + ((p.y - from.y) * i) / steps });
    last.current = p;
  };

  const fill = mode => {
    const ctx = maskRef.current.getContext('2d');
    if (mode === 'clear') return ctx.clearRect(0, 0, width, height);
    if (mode === 'all') {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = MASK_COLOUR;
      return ctx.fillRect(0, 0, width, height);
    }
    // invert, or paint just the sprite (every visible pixel of the frame)
    const data = ctx.getImageData(0, 0, width, height);
    let sprite;
    if (mode === 'sprite') {
      const tmp = document.createElement('canvas');
      tmp.width = width;
      tmp.height = height;
      const t = tmp.getContext('2d');
      t.drawImage(img, 0, 0);
      sprite = t.getImageData(0, 0, width, height).data;
    }
    for (let i = 0; i < data.data.length; i += 4) {
      const on = mode === 'invert' ? data.data[i + 3] <= 127 : data.data[i + 3] > 127 || sprite[i + 3] > 8;
      data.data[i] = 255;
      data.data[i + 1] = 45;
      data.data[i + 2] = 111;
      data.data[i + 3] = on ? 255 : 0;
    }
    ctx.putImageData(data, 0, 0);
  };

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      // white = change, black = keep
      const src = maskRef.current.getContext('2d').getImageData(0, 0, width, height);
      const out = document.createElement('canvas');
      out.width = width;
      out.height = height;
      const o = out.getContext('2d');
      const data = o.createImageData(width, height);
      for (let i = 0; i < src.data.length; i += 4) {
        const v = src.data[i + 3] > 127 ? 255 : 0;
        data.data[i] = data.data[i + 1] = data.data[i + 2] = v;
        data.data[i + 3] = 255;
      }
      o.putImageData(data, 0, 0);
      await api(`requests/${req.id}`, { method: 'POST', body: { mask: out.toDataURL('image/png'), note: note || undefined } });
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

function PoseEditor({ req, disabled, onSubmitted }) {
  const starts = req.payload.poses;
  const directions = Object.keys(starts);
  const [poses, setPoses] = useState(() => Object.fromEntries(directions.map(d => [d, starts[d].joints])));
  const [dir, setDir] = useState(directions[0]);
  const [selected, setSelected] = useState();
  const [zoom, setZoom] = useState(() => Math.max(2, Math.min(12, Math.floor(640 / Math.max(starts[directions[0]].size.width, starts[directions[0]].size.height)))));
  const [motion, setMotion] = useState(req.payload.motion ?? req.motions.find(m => /walk/.test(m)) ?? req.motions[0]);
  const [preview, setPreview] = useState();
  const [frame, setFrame] = useState(0);
  const [note, setNote] = useState('');
  const [error, setError] = useState();
  const [busy, setBusy] = useState(false);
  const drag = useRef();
  const svg = useRef();
  const { width, height } = starts[dir].size;
  const joints = poses[dir];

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
      setPreview(await api(`requests/${req.id}/preview`, { method: 'POST', body: { direction: dir, joints, motion } }));
    } catch (e) {
      setError(e.message);
    }
  };

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await api(`requests/${req.id}`, { method: 'POST', body: { poses, note: note || undefined } });
      onSubmitted();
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
          <img class="pix" src=${req.stills[dir]} width=${w} height=${h} alt=${`${dir} still`} />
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
              ${req.motions.map(m => html`<option value=${m}>${m}</option>`)}
            </select>
          </label>
          <button disabled=${!motion} onClick=${() => (preview ? setPreview(undefined) : play())}>${preview ? 'Stop' : 'Play on this pose'}</button>
          <label>Zoom ${zoom}×<input type="range" min="1" max="16" value=${zoom} onInput=${e => setZoom(Number(e.target.value))} /></label>
        </div>
        ${!disabled &&
        html`<div class="card stack">
          <label>Note for Claude (optional)<textarea value=${note} onInput=${e => setNote(e.target.value)} placeholder="e.g. the estimate had the arms swapped facing north" /></label>
          <div class="row">
            <button class="primary" disabled=${busy} onClick=${submit}>Save poses</button>
            <button class="danger" disabled=${busy} onClick=${async () => (await api(`requests/${req.id}/cancel`, { method: 'POST', body: {} }), onSubmitted())}>Cancel</button>
          </div>
          ${error && html`<p class="error-box">${error}</p>`}
        </div>`}
      </div>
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

function AssetEditor({ assetId, review, onReviewed }) {
  const data = useApi(`assets/${assetId}`);
  const [stage, setStage] = useState();
  const [anim, setAnim] = useState();
  const [dir, setDir] = useState();
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [onion, setOnion] = useState(false);
  const [viewTool, setViewTool] = useState('place');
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

  const d = data.data;
  const asset = d?.asset;

  // initialise selections and the editable draft when the asset loads
  useEffect(() => {
    if (!d) return;
    const st = stage ?? (Object.keys(d.frames).length ? 'frames' : 'raw');
    const set = d[st];
    const a = anim && set[anim] ? anim : asset.defaultAnimation && set[asset.defaultAnimation] ? asset.defaultAnimation : Object.keys(set)[0];
    const dirs = a ? set[a] : {};
    const dd = dir && dirs[dir] ? dir : asset.defaultDirection && dirs[asset.defaultDirection] ? asset.defaultDirection : asset.directions.find(x => dirs[x]);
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
    loadImages(urls).then(imgs => live && (setImages(imgs), setFrame(0)));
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

  // keys: V/H/Z pick tools, Esc leaves a candidate (Space and Alt/Shift are usePanZoom's)
  useEffect(() => {
    const down = e => {
      if (isTyping(e.target) || e.ctrlKey || e.metaKey || e.code === 'Space') return;
      if (e.key === 'Escape') setCandidate(undefined);
      else if (!e.altKey && !e.repeat) {
        const t = { v: 'place', h: 'pan', z: 'zoom' }[e.key.toLowerCase()];
        if (t) setViewTool(t);
      }
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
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
      const prev = images[(frame - 1 + images.length) % images.length];
      if (prev) {
        ctx.globalAlpha = 0.3;
        ctx.drawImage(prev, left, top, cw, ch);
        ctx.globalAlpha = 1;
      }
    }
    ctx.drawImage(shown, left, top, cw, ch);
    if (editable) {
      ctx.fillStyle = 'rgba(229,72,77,0.85)';
      ctx.fillRect(left, top + (draft.baselineY + 1) * k, cw, 1);
      const px = left + (draft.pivot.x + 0.5) * k;
      const py = top + (draft.pivot.y + 0.5) * k;
      ctx.fillStyle = 'rgba(0,144,255,0.95)';
      ctx.fillRect(px - 6, py, 13, 1.5);
      ctx.fillRect(px, py - 6, 1.5, 13);
      ctx.font = '11px system-ui';
      for (const [name, p] of Object.entries(draft.attachmentPoints)) {
        const ax = left + (p.x + 0.5) * k;
        const ay = top + (p.y + 0.5) * k;
        ctx.fillStyle = 'rgba(47,170,90,0.95)';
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
          href=${`#/task/new?${new URLSearchParams({ asset: asset.id, stage: stage ?? 'frames', ...(anim ? { anim } : {}), ...(dir ? { dir } : {}), ...(!playing && images.length > 1 ? { frame: String(frame + 1) } : {}) })}`}
        >New task</a>
        <a href=${`#/history/${encodeURIComponent(asset.id)}`}>History</a>
        <span class=${`pill ${asset.status}`}>${asset.status}</span>
      </div>
    </div>`}
    <p class="muted" style="margin-top:0">${asset.description} · ${asset.canvas.width}×${asset.canvas.height} · ${asset.kind}</p>
    ${d.export?.stale &&
    html`<p class="notice">Changed since it was exported on ${fmtTime(d.export.exportedAt)} (${d.export.changesSince.join('; ')}). Export it again to update the game.</p>`}
    ${asset.reviewNotes && html`<p>Last review: ${asset.reviewNotes}</p>`}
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
              ].map(([t, label, title]) => html`<button class=${viewTool === t ? 'on' : ''} title=${title} onClick=${() => setViewTool(t)}>${label}</button>`)}
            </span>
            <${ZoomControls} pz=${pz} pixel=${d.pixel} pctTitle="Zoom, relative to the asset canvas" fitTitle="Fit the frame in the viewer" />
          </div>
          ${viewing &&
          html`<div class="row viewing">
            <span>Viewing candidate ${candidate.fi + 1} of ${viewing.files.length} from <span class="mono">${viewing.genId}</span>${candImg ? ` · ${candImg.naturalWidth}×${candImg.naturalHeight}` : ''}</span>
            <button onClick=${() => setCandidate(undefined)}>Back to frames</button>
          </div>`}
          <div class="viewer" ref=${viewerRef}>
            <div
              class="viewer-scroll"
              ref=${scrollRef}
              style=${{ cursor: pz.cursor(viewTool, editable ? 'crosshair' : 'default') }}
              onScroll=${() => drawRef.current()}
              onPointerDown=${e => pz.pointerDown(e, viewTool, place)}
              onPointerMove=${pz.pointerMove}
              onPointerUp=${pz.endDrag}
              onPointerCancel=${pz.endDrag}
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
        <div class="card stack">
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
        </div>
        ${spec &&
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
        <div class="card stack">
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
        </div>
      </div>
    </div>
  `;
}

render(html`<${App} />`, document.getElementById('app'));
