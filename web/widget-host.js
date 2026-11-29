// Widget preview (SPEC §12, Phase 10): a minimal MCP Apps host, so Atelier's
// widgets can be checked in any browser without Claude Desktop. The widget runs
// in a sandboxed iframe with no same-origin access, as a real host runs it, and
// talks to this page over postMessage (JSON-RPC). Tool calls go to the web
// server, which runs them through an in-process MCP client; only free tools.

import { apiHeaders } from './session.js';

const $ = id => document.getElementById(id);
const frame = $('widget');
const log = (kind, text) => {
  const li = document.createElement('li');
  li.className = kind;
  li.textContent = `${new Date().toLocaleTimeString()} · ${kind}: ${text}`;
  $('log').prepend(li);
};

let current = { tool: undefined, args: {}, result: undefined };
/** inline, or fullscreen (Phase 20): the frame covers the page, as Claude's side panel does */
let mode = 'inline';

function setMode(next) {
  mode = next;
  frame.classList.toggle('full', mode === 'fullscreen');
  if (mode === 'inline') frame.style.height = frame.dataset.inlineHeight ?? '120px';
  send({
    method: 'ui/notifications/host-context-changed',
    params: { displayMode: mode, containerDimensions: mode === 'fullscreen' ? { width: innerWidth, height: innerHeight } : { maxHeight: 4000, width: frame.clientWidth } },
  });
}

async function post(path, body) {
  const res = await fetch(path, { method: 'POST', headers: apiHeaders(true), body: JSON.stringify(body) });
  return read(res);
}

const get = async path => read(await fetch(path, { headers: apiHeaders() }));

async function read(res) {
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
  return data;
}

const send = msg => {
  if (msg.method) log('host', msg.method);
  frame.contentWindow?.postMessage({ jsonrpc: '2.0', ...msg }, '*');
};
const reply = (id, result) => send({ id, result });
const fail = (id, message, code = -32603) => send({ id, error: { code, message } });

const dark = () => matchMedia('(prefers-color-scheme: dark)').matches;

addEventListener('message', async e => {
  if (e.source !== frame.contentWindow) return;
  const m = e.data;
  if (!m || m.jsonrpc !== '2.0') return;
  try {
    switch (m.method) {
      case 'ui/initialize':
        return reply(m.id, {
          protocolVersion: m.params?.protocolVersion ?? '2026-01-26',
          hostInfo: { name: 'atelier-widget-preview', version: '1' },
          hostCapabilities: { openLinks: {}, serverTools: {}, logging: {}, updateModelContext: { text: {} }, message: { text: {} } },
          hostContext: {
            theme: dark() ? 'dark' : 'light',
            displayMode: mode,
            availableDisplayModes: ['inline', 'fullscreen'],
            platform: 'web',
            containerDimensions: { maxHeight: 4000, width: frame.clientWidth },
            toolInfo: current.tool ? { tool: { name: current.tool, inputSchema: { type: 'object' } } } : undefined,
          },
        });
      case 'ui/notifications/initialized':
        send({ method: 'ui/notifications/tool-input', params: { arguments: current.args } });
        if (current.result) send({ method: 'ui/notifications/tool-result', params: current.result });
        return;
      case 'tools/call': {
        log('tool', `${m.params.name} ${JSON.stringify(m.params.arguments ?? {}).slice(0, 160)}`);
        // Claude Desktop's answer when a Code session's widget mounted before it could route widget calls
        if ($('refuse').checked) return fail(m.id, 'IPC not available for MCP tool call');
        const r = await post('/api/widget/call', { name: m.params.name, arguments: m.params.arguments ?? {} });
        if (r.isError) log('error', r.content?.map(c => c.text).join(' '));
        return reply(m.id, r);
      }
      case 'ui/message': {
        const text = (m.params?.content ?? []).map(c => c.text ?? `[${c.type}]`).join(' ');
        log('message', `to Claude, as the user: “${text}”`);
        return reply(m.id, {});
      }
      case 'ui/update-model-context': {
        const text = (m.params?.content ?? []).map(c => c.text ?? `[${c.type}]`).join(' ');
        log('context', text || JSON.stringify(m.params?.structuredContent ?? {}));
        return reply(m.id, {});
      }
      case 'ui/open-link':
        window.open(m.params.url, '_blank', 'noopener');
        return reply(m.id, {});
      case 'ui/request-display-mode': {
        const want = m.params?.mode === 'fullscreen' ? 'fullscreen' : 'inline';
        log('mode', want);
        reply(m.id, { mode: want });
        if (want !== mode) setMode(want);
        return;
      }
      case 'ui/notifications/size-changed':
        if (m.params?.height) {
          frame.dataset.inlineHeight = `${Math.min(4000, Math.ceil(m.params.height) + 2)}px`;
          if (mode === 'inline') frame.style.height = frame.dataset.inlineHeight;
          log('size', `${m.params.height}px`);
        }
        return;
      case 'notifications/message':
        return log('log', JSON.stringify(m.params?.data ?? m.params));
      case 'ping':
        return reply(m.id, {});
      default:
        if (m.id !== undefined && m.method) return fail(m.id, `Not supported here: ${m.method}`, -32601);
    }
  } catch (err) {
    if (m.id !== undefined) fail(m.id, err instanceof Error ? err.message : String(err));
    log('error', err instanceof Error ? err.message : String(err));
  }
});

function showResult(r) {
  const out = $('result');
  out.innerHTML = '';
  for (const c of r.content ?? []) {
    if (c.type === 'text') {
      const pre = document.createElement('pre');
      pre.textContent = c.text;
      out.append(pre);
    } else if (c.type === 'image') {
      const img = document.createElement('img');
      img.src = `data:${c.mimeType};base64,${c.data}`;
      img.alt = 'tool image';
      out.append(img);
    }
  }
}

async function run() {
  const tool = $('tool').value;
  let args;
  try {
    args = JSON.parse($('args').value || '{}');
  } catch {
    return log('error', 'The arguments are not valid JSON');
  }
  $('run').disabled = true;
  try {
    const r = await post('/api/widget/call', { name: tool, arguments: args });
    current = { tool, args, result: r };
    showResult(r);
    location.hash = new URLSearchParams({ tool, args: JSON.stringify(args) }).toString();
    if (!r.structuredContent?.view) log('note', `${tool} returned no widget data (an error, or nothing to show): the text above is all a host would show`);
    // a fresh frame per result, as a host renders a new widget per tool call
    const { html } = await get('/api/widget/resource');
    mode = 'inline';
    frame.classList.remove('full');
    delete frame.dataset.inlineHeight;
    frame.style.height = '120px';
    frame.srcdoc = html;
  } catch (e) {
    log('error', e instanceof Error ? e.message : String(e));
  } finally {
    $('run').disabled = false;
  }
}

async function init() {
  const { tools, uri } = await get('/api/widget/tools');
  $('uri').textContent = uri;
  for (const name of tools) {
    const o = document.createElement('option');
    o.value = name;
    o.textContent = name;
    $('tool').append(o);
  }
  const q = new URLSearchParams(location.hash.slice(1));
  if (q.get('tool')) $('tool').value = q.get('tool');
  $('args').value = q.get('args') ?? '{"assetId": ""}';
  $('run').onclick = run;
  if (q.get('tool') && q.get('run') !== '0') run();
}
init().catch(e => log('error', e.message));
