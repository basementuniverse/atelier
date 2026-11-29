// Atelier companion web app. Preact + htm, served without a build step: the shell (header, routes);
// each page is in pages/, shared parts in components/ and ui/. The sections (Phase 12) follow the
// way an art department works: Home, Direction, Production, Studios, Work, Ship, with Settings and
// costs at the side.
import { render } from 'preact';
import { useEffect, useErrorBoundary, useState } from 'preact/hooks';
import { AssistantPanel } from './components/assistant.js';
import { ModelPage } from './pages/model.js';
import { MotionsPage } from './pages/motions.js';
import { html, useApi, useRoute } from './components/core.js';
import { useNotifications } from './components/workflow.js';
import { AssetPage } from './pages/asset.js';
import { Direction } from './pages/direction.js';
import { ExportPage } from './pages/export.js';
import { Home } from './pages/home.js';
import { NewAsset } from './pages/new-asset.js';
import { NewReference } from './pages/new-reference.js';
import { Production } from './pages/production.js';
import { RequestPage } from './pages/request.js';
import { RigPage } from './pages/rig.js';
import { Settings } from './pages/settings.js';
import { Ship } from './pages/ship.js';
import { Studios } from './pages/studios.js';
import { KitStudio } from './pages/studio.js';
import { TaskPage } from './pages/task.js';
import { Work } from './pages/work.js';

// -----------------------------------------------------------------------------

/**
 * Routes from before Phase 12, to where they live now. Links in old
 * conversations, tool results and bookmarks still land.
 */
export function redirectOf(route) {
  const [page, a] = route;
  const id = a ? `/${encodeURIComponent(a)}` : '';
  switch (page) {
    case 'inbox':
      return '#/work';
    case 'queue':
      return '#/work/queue';
    case 'assets':
      return '#/production';
    case 'style':
      return '#/direction';
    case 'history':
      return `#/settings/history${id}`;
    case 'model':
      return a ? `#/studio/model${id}` : '#/studio';
    case 'rig':
      return a ? `#/studio/joints${id}` : '#/studio';
    case 'motions':
      return '#/studio/motions';
    case 'export':
      return a ? `#/ship${id}` : '#/ship';
    case 'dashboard':
      return '#/settings';
    default:
      return undefined;
  }
}

/** The section a page belongs to, for the header */
const SECTION = { '': '', direction: 'direction', production: 'production', asset: 'production', 'new-asset': 'production', 'new-reference': 'production', studio: 'studio', work: 'work', task: 'work', request: 'work', ship: 'ship', settings: 'settings' };

/** Other running Atelier web apps (one per project), with requests waiting in them */
function ProjectSwitcher({ instances, name }) {
  const others = (instances ?? []).filter(i => !i.self);
  if (!others.length) return html`<span class="project">${name}</span>`;
  return html`<select
    class="project"
    aria-label="Project"
    value="self"
    onChange=${e => e.target.value !== 'self' && (location.assign(e.target.value))}
  >
    <option value="self">${name}</option>
    ${others.map(i => html`<option value=${i.open}>${i.name}${i.openRequests ? ` (${i.openRequests} waiting)` : ''}</option>`)}
  </select>`;
}

/** A page that throws shows what went wrong instead of a blank page (and the routes test looks for it) */
function PageBoundary({ children }) {
  const [error, reset] = useErrorBoundary(e => console.error(e));
  if (error) {
    return html`<div class="error-box" data-page-error>
      This page failed: ${String(error.message ?? error)} <button onClick=${reset}>Try again</button>
    </div>`;
  }
  return children;
}

/** Shown when the server doesn't know this tab: no token kept for this address, or another game has the port now */
function Locked() {
  return html`<main><div class="card stack" data-locked>
    <h1 style="margin:0">Open this page from a link</h1>
    <p style="margin:0">Atelier's web app only opens for links it made itself. Ask Claude for "Atelier's web app", or run <code>atelier web</code> in the game's folder, and open the link once in this browser. This tab then carries on by itself.</p>
  </div></main>`;
}

function App() {
  const route = useRoute();
  const status = useApi('status', { interval: 5000 });
  const instances = useApi('instances', { interval: 10000 });
  const page = route[0] ?? '';
  const name = status.data?.project.name ?? '';
  const render = status.data?.style.render;
  const redirect = redirectOf(route);
  useEffect(() => {
    if (redirect) location.replace(redirect + (location.hash.includes('?') ? `?${location.hash.split('?')[1]}` : ''));
  }, [redirect]);
  useEffect(() => {
    if (name) document.title = `${name} · Atelier`;
  }, [name]);
  // pixel art is enlarged with hard edges; painted styles are smoothed (style.css)
  useEffect(() => {
    if (render) document.documentElement.dataset.render = render;
  }, [render]);
  useNotifications(status.data, name || 'Atelier');
  // the assistant's panel (Phase 15), beside every page; it stays open from page to page
  const [chat, setChat] = useState(() => localStorage.getItem('atelier.chatOpen') === '1');
  useEffect(() => {
    localStorage.setItem('atelier.chatOpen', chat ? '1' : '0');
    document.body.classList.toggle('with-chat', chat);
  }, [chat]);
  if (status.code === 401) return html`<${Locked} />`;
  const others = (instances.data ?? []).filter(i => !i.self && i.openRequests);
  let body;
  if (redirect) body = html`<p class="muted">Moved: opening ${redirect}…</p>`;
  else if (page === '') body = html`<${Home} status=${status} />`;
  else if (page === 'direction') body = html`<${Direction} />`;
  else if (page === 'production') body = html`<${Production} />`;
  else if (page === 'asset') body = html`<${AssetPage} id=${route[1]} tab=${route[2]} key=${`${route[1]}?${location.hash.split('?')[1] ?? ''}`} />`;
  else if (page === 'studio' && route[1] === 'model' && route[2]) body = html`<${ModelPage} assetId=${route[2]} key=${route[2]} />`;
  else if (page === 'studio' && route[1] === 'joints' && route[2]) body = html`<${RigPage} assetId=${route[2]} key=${route[2]} />`;
  else if (page === 'studio' && route[1] === 'motions') body = html`<${MotionsPage} />`;
  else if (page === 'studio' && route[1] && !['model', 'joints', 'motions'].includes(route[1])) body = html`<${KitStudio} kitId=${route[1]} key=${route[1]} />`;
  else if (page === 'studio') body = html`<${Studios} />`;
  else if (page === 'work') body = html`<${Work} tab=${route[1]} others=${others} />`;
  else if (page === 'ship' && route[1]) body = html`<${ExportPage} assetId=${route[1]} key=${route[1]} />`;
  else if (page === 'ship') body = html`<${Ship} />`;
  else if (page === 'settings') body = html`<${Settings} status=${status} tab=${route[1]} assetId=${route[2]} />`;
  else if (page === 'new-asset') body = html`<${NewAsset} />`;
  else if (page === 'new-reference') body = html`<${NewReference} />`;
  else if (page === 'request') body = html`<${RequestPage} id=${route[1]} key=${route[1]} onDone=${status.reload} />`;
  else if (page === 'task') body = html`<${TaskPage} id=${route[1]} key=${location.hash} onChange=${status.reload} />`;
  else body = html`<p>Not found</p>`;
  const waiting = status.data?.tasks?.waiting ?? 0;
  const open = (status.data?.openRequests ?? 0) + waiting;
  const queued = status.data?.tasks?.queued ?? 0;
  const runs = (status.data?.runs?.running ?? 0) + (status.data?.runs?.waiting ?? 0);
  const section = SECTION[page];
  const nav = (id, label, extra, title) => html`<a href=${`#/${id}`} title=${title ?? ''} class=${section === id ? 'active' : ''}>${label}${extra}</a>`;
  return html`
    <header class="top">
      <a class="brand" href="#/"><img class="logo-icon" src="/atelier-icon.png" alt="" />Atelier</a>
      <${ProjectSwitcher} instances=${instances.data} name=${name} />
      <nav>
        ${nav('', 'Home')} ${nav('direction', 'Direction', null, 'Style guide, palette, cameras, references')}
        ${nav('production', 'Production', null, 'Every asset by stage')} ${nav('studio', 'Studios', null, 'Model, Motions, Joints')}
        ${nav(
          'work',
          'Work',
          html`${open ? html`<span class="badge" title="Waiting for you">${open}</span>` : null}${queued || runs ? html`<span class="badge quiet" title="Queued for Claude, and recipes running">${queued + runs}</span>` : null}`,
          'Waiting for you, the queue, recipe runs'
        )}
        ${nav('ship', 'Ship', null, 'Exports')}
        <span class="nav-side">
          ${nav('settings', 'Settings', null, 'Keys, budgets, balances, the ledger, history')}
          <button class=${`chat-toggle ${chat ? 'on' : ''}`} title="Ask Claude about this page" aria-pressed=${chat} onClick=${() => setChat(!chat)}>Ask Claude</button>
        </span>
      </nav>
      ${status.error && html`<span class="error-box">${status.error}</span>`}
    </header>
    <main><${PageBoundary} key=${page}>${body}</${PageBoundary}></main>
    ${chat && html`<${AssistantPanel} onClose=${() => setChat(false)} />`}
  `;
}

render(html`<${App} />`, document.getElementById('app'));
