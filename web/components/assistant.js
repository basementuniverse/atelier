// The assistant's panel (SPEC §12 Phase 15): Claude beside every page, knowing the route, the asset,
// the viewer's frame and any marks drawn on it. Replies stream in; a call that would spend money
// stops and waits here for Approve or Decline.
import { apiHeaders } from '../session.js';
import { useEffect, useRef, useState } from 'preact/hooks';
import { html, api } from './core.js';
import { fmtUsd } from '../ui/common.js';

/**
 * What the page shows, for the assistant: pages with a frame viewer set it
 * (the asset editor: its frame and marks); the route and asset come from the hash.
 */
export const pageContext = { frame: undefined, marks: undefined };
export function setPageContext(patch) {
  Object.assign(pageContext, patch);
}

/** The asset a route is about, if any */
export function routeAsset(hash) {
  const parts = hash.replace(/^#\/?/, '').split('?')[0].split('/').map(decodeURIComponent);
  if (parts[0] === 'asset' || parts[0] === 'ship') return parts[1];
  if (parts[0] === 'studio' && ['model', 'joints'].includes(parts[1])) return parts[2];
  if (parts[0] === 'studio' && parts[1] && !['motions'].includes(parts[1])) return parts[1];
  return undefined;
}

function contextNow() {
  const route = location.hash || '#/';
  const assetId = routeAsset(route);
  return {
    route,
    ...(assetId ? { assetId } : {}),
    ...(pageContext.frame && assetId ? { frame: pageContext.frame } : {}),
    ...(pageContext.marks?.length && assetId ? { marks: pageContext.marks.slice(0, 50).map(m => ({ id: m.id, type: m.type, at: m.at, ...(m.note ? { note: m.note } : {}) })) } : {}),
  };
}

/** Plain text with `code`, **bold**, lists and #/ routes as links: enough for short replies */
function Rich({ text }) {
  const inline = s => {
    const out = [];
    const re = /(`[^`]+`|\*\*[^*]+\*\*|#\/[\w\-/.?=&%]+)/g;
    let last = 0;
    for (const m of s.matchAll(re)) {
      if (m.index > last) out.push(s.slice(last, m.index));
      const t = m[0];
      if (t.startsWith('`')) out.push(html`<code>${t.slice(1, -1)}</code>`);
      else if (t.startsWith('**')) out.push(html`<strong>${t.slice(2, -2)}</strong>`);
      else out.push(html`<a href=${t.replace(/[.,;:)]+$/, '')}>${t}</a>`);
      last = m.index + t.length;
    }
    if (last < s.length) out.push(s.slice(last));
    return out;
  };
  const blocks = text.split(/\n{2,}/);
  return html`${blocks.map(b => {
    const lines = b.split('\n');
    if (lines.every(l => /^\s*([-*]|\d+\.)\s/.test(l))) return html`<ul>${lines.map(l => html`<li>${inline(l.replace(/^\s*([-*]|\d+\.)\s/, ''))}</li>`)}</ul>`;
    return html`<p>${lines.map((l, i) => html`${i ? html`<br />` : ''}${inline(l)}`)}</p>`;
  })}`;
}

function brief(input) {
  const s = JSON.stringify(input ?? {});
  return s.length > 140 ? `${s.slice(0, 137)}…` : s;
}

function ToolItem({ item }) {
  const r = item.result;
  return html`<details class=${`chat-tool ${r?.isError ? 'error' : ''}`}>
    <summary><span class="muted">${r ? (r.isError ? '✕' : '✓') : '…'}</span> <code>${item.name}</code> <span class="muted">${brief(item.input)}</span></summary>
    ${r &&
    html`<div class="chat-tool-result">
      ${r.text && html`<pre>${r.text.length > 4000 ? `${r.text.slice(0, 4000)}…` : r.text}</pre>`}
      ${r.images?.length > 0 && html`<div class="chat-images">${r.images.map(src => html`<a href=${src} target="_blank" rel="noopener"><img src=${src} alt="" /></a>`)}</div>`}
    </div>`}
  </details>`;
}

function Approval({ waiting, busy, onAnswer }) {
  return html`<div class="chat-approval">
    <strong>${waiting.kind === 'recipe' ? 'Run this recipe? It spends money.' : 'This call spends money.'}</strong>
    <div><code>${waiting.name}</code> <span class="muted">${brief(waiting.input)}</span></div>
    <div class="muted">${waiting.estimate.usd != null ? html`About <b>${fmtUsd(waiting.estimate.usd)}</b>. ` : ''}${waiting.estimate.text}</div>
    <div class="row">
      <button class="primary" disabled=${busy} onClick=${() => onAnswer(true)}>Approve</button>
      <button disabled=${busy} onClick=${() => onAnswer(false)}>Decline</button>
    </div>
  </div>`;
}

const SUGGESTIONS = ['What should I do next here?', 'Explain what this page shows', "Review this asset's art"];

export function AssistantPanel({ onClose }) {
  const [info, setInfo] = useState();
  const [conv, setConv] = useState();
  const [items, setItems] = useState([]);
  const [pending, setPending] = useState(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState();
  const list = useRef();
  const stick = useRef(true);

  const loadInfo = () => api('assistant').then(setInfo, e => setError(e.message));
  const open = async id => {
    setError(undefined);
    const c = await api(`assistant/conversations/${encodeURIComponent(id)}`);
    setConv(c);
    setItems(c.items);
    setPending(c.pending);
    localStorage.setItem('atelier.chat', c.id);
  };
  useEffect(() => {
    loadInfo();
    const last = localStorage.getItem('atelier.chat');
    if (last) open(last).catch(() => localStorage.removeItem('atelier.chat'));
  }, []);
  useEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items, pending, busy]);

  /** Read a streamed turn: one JSON event per line, then the conversation as kept */
  const stream = async (id, path, body) => {
    setBusy(true);
    setError(undefined);
    try {
      const res = await fetch(`/api/${path}`, { method: 'POST', headers: apiHeaders(true), body: JSON.stringify(body) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (line.trim()) apply(JSON.parse(line));
        }
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
      loadInfo();
      api(`assistant/conversations/${id}`).then(c => (setConv(c), setItems(c.items), setPending(c.pending)), () => {});
    }
  };

  const apply = e => {
    if (e.type === 'text' || e.type === 'thinking') {
      const kind = e.type;
      setItems(xs => {
        const last = xs[xs.length - 1];
        if (last?.kind === kind && last.live) return [...xs.slice(0, -1), { ...last, text: last.text + e.text }];
        return [...xs, { kind, text: e.text, live: true }];
      });
    } else if (e.type === 'tool') setItems(xs => [...xs.map(x => ({ ...x, live: false })), { kind: 'tool', id: e.id, name: e.name, input: e.input }]);
    else if (e.type === 'tool_result') setItems(xs => xs.map(x => (x.kind === 'tool' && x.id === e.id ? { ...x, result: { isError: e.isError, text: e.text, images: e.images } } : x)));
    else if (e.type === 'approval') setPending(e.waiting);
    else if (e.type === 'navigate') location.hash = e.route;
    else if (e.type === 'usage') setConv(c => (c ? { ...c, usd: e.total } : c));
    else if (e.type === 'error') setItems(xs => [...xs, { kind: 'error', text: e.message }]);
  };

  const send = async words => {
    const t = (words ?? text).trim();
    if (!t || busy) return;
    let c = conv;
    if (!c) {
      try {
        c = await api('assistant/conversations', { method: 'POST', body: {} });
      } catch (e) {
        return setError(e.message);
      }
      setConv(c);
      localStorage.setItem('atelier.chat', c.id);
    }
    const context = contextNow();
    setItems(xs => [...xs, { kind: 'user', text: t, page: context.route }]);
    setText('');
    stick.current = true;
    await stream(c.id, `assistant/conversations/${c.id}/messages`, { text: t, context });
  };
  const answer = async approve => {
    const w = pending;
    setPending(null);
    setItems(xs => [...xs, { kind: 'note', text: approve ? `Approved ${w.name}.` : `Declined ${w.name}.` }]);
    await stream(conv.id, `assistant/conversations/${conv.id}/answer`, { approve });
  };
  const fresh = () => {
    setConv(undefined);
    setItems([]);
    setPending(null);
    localStorage.removeItem('atelier.chat');
  };
  const stop = () => conv && api(`assistant/conversations/${conv.id}/stop`, { method: 'POST', body: {} }).catch(() => {});

  const unavailable = info && !info.available;
  return html`<aside class="chat" aria-label="Assistant">
    <div class="chat-head">
      <strong>Claude</strong>
      <select aria-label="Conversation" value=${conv?.id ?? ''} onChange=${e => (e.target.value ? open(e.target.value) : fresh())}>
        <option value="">New conversation</option>
        ${(info?.conversations ?? []).map(c => html`<option value=${c.id}>${c.title}</option>`)}
      </select>
      <button title="Start a new conversation" onClick=${fresh}>New</button>
      <button class="chat-close" title="Close" aria-label="Close" onClick=${onClose}>×</button>
    </div>
    <div class="chat-meta muted">
      ${info ? html`${info.model} · today ${fmtUsd(info.spentToday)} of ${fmtUsd(info.perDayUsd)}${conv ? html` · this conversation ${fmtUsd(conv.usd ?? 0)}` : ''}` : '…'}
    </div>
    <div class="chat-list" ref=${list} onScroll=${e => (stick.current = e.target.scrollHeight - e.target.scrollTop - e.target.clientHeight < 40)}>
      ${unavailable &&
      html`<div class="notice">The assistant needs an Anthropic API key: add <code>ANTHROPIC_API_KEY</code> to Atelier's <code>.env</code> (Setup, Anthropic), then restart. Its use is billed by the API, apart from a Claude subscription.</div>`}
      ${!unavailable && !items.length &&
      html`<div class="chat-empty muted">
        <p>Ask about this page, what to do next, or ask for something to be made. Free tools run at once; anything that spends money waits for your OK here.</p>
        ${SUGGESTIONS.map(s => html`<button onClick=${() => send(s)} disabled=${busy}>${s}</button>`)}
      </div>`}
      ${items.map(it =>
        it.kind === 'user'
          ? html`<div class="chat-user"><${Rich} text=${it.text} />${it.page && html`<div class="muted chat-page">on ${it.page.split('\n')[0].replace(/^Page: /, '')}</div>`}</div>`
          : it.kind === 'text'
            ? html`<div class="chat-text"><${Rich} text=${it.text} /></div>`
            : it.kind === 'thinking'
              ? html`<details class="chat-thinking"><summary class="muted">Thinking</summary><${Rich} text=${it.text} /></details>`
              : it.kind === 'tool'
                ? html`<${ToolItem} item=${it} />`
                : it.kind === 'error'
                  ? html`<div class="error-box">${it.text}</div>`
                  : html`<div class="muted chat-note">${it.text}</div>`
      )}
      ${pending && html`<${Approval} waiting=${pending} busy=${busy} onAnswer=${answer} />`}
      ${busy && html`<div class="muted chat-note">Working… <button onClick=${stop}>Stop</button></div>`}
    </div>
    ${error && html`<div class="error-box">${error}</div>`}
    <form
      class="chat-input"
      onSubmit=${e => {
        e.preventDefault();
        send();
      }}
    >
      <textarea
        rows="3"
        placeholder=${pending ? 'Answer the call above first' : 'Ask Claude… (Enter to send)'}
        value=${text}
        disabled=${unavailable || !!pending}
        onInput=${e => setText(e.target.value)}
        onKeyDown=${e => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
      ></textarea>
      <button class="primary" type="submit" disabled=${busy || unavailable || !!pending || !text.trim()}>Send</button>
    </form>
  </aside>`;
}
