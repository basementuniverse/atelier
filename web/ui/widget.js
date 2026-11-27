// The MCP Apps widget (SPEC §12, Phase 10): one document for every Atelier
// tool that has a view. The tool result's structuredContent.view picks it.
// Widgets hold no state of their own: everything they change goes through a
// tool, into the same files and database as the web app.
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { html } from './common.js';
import { FramePlayer, IssueList } from './player.js';
import { CandidateGrid } from './gallery.js';
import { ReviewControls } from './review.js';
import { QueuePlan } from './queue.js';
import { BalanceList, SpendMeters } from './meters.js';
import { ExportPlayer } from './export-player.js';
import { ObjectPicker } from './objects.js';
import { MaskEditor } from './mask.js';
import { PoseEditor } from './pose.js';
import { MarkupEditor } from './marks.js';

// sizes are reported by reportSize below, not the SDK's autoResize: that waits on
// requestAnimationFrame, which a host's sandboxed frame may not run until it's on screen
// it can be shown in full screen (Phase 20), where the host offers it: the painters want the room
const app = new App({ name: 'atelier-widget', version: '1' }, { availableDisplayModes: ['inline', 'fullscreen'] }, { autoResize: false });

/** What the host has said about where the widget is shown (display mode, theme), kept outside the tree like the result */
let hostContext = {};
const contextListeners = new Set();
/** Measure again (set by reportSize once connected) */
let remeasure = () => {};

/** Tell the host how tall the widget is, whenever that changes */
function reportSize() {
  let last = 0;
  let timer;
  const measure = () => {
    timer = undefined;
    // in full screen the host sizes the frame; the widget scrolls inside it
    if (hostContext.displayMode === 'fullscreen') return;
    const el = document.documentElement;
    const before = el.style.height;
    el.style.height = 'max-content';
    // a pixel spare: a fractional layout height otherwise tips the frame into a scrollbar. (Not
    // documentElement.scrollHeight: it's never less than the frame, so the spare pixel would feed back.)
    const height = Math.ceil(Math.max(el.getBoundingClientRect().height, document.body.scrollHeight)) + 1;
    el.style.height = before;
    if (height === last) return;
    last = height;
    app.sendSizeChanged({ height }).catch(() => {});
  };
  const schedule = () => (timer ??= setTimeout(measure, 30));
  remeasure = () => ((last = 0), schedule());
  const observer = new ResizeObserver(schedule);
  observer.observe(document.documentElement);
  observer.observe(document.body);
  // images and details elements can change the height without resizing the observed boxes first
  new MutationObserver(schedule).observe(document.body, { subtree: true, childList: true, attributes: true });
  schedule();
}

const textOf = r => (r?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n');

/**
 * The host answered a tool call with a JSON-RPC error instead of a tool result:
 * it couldn't run the call for this widget. (Claude Desktop says "IPC not
 * available for MCP tool call" when the widget mounted before the Code
 * session was ready to take widget calls; that frame never recovers.)
 */
class Unreachable extends Error {
  constructor(said) {
    const quote = said.replace(/^MCP error -?\d+:\s*/, '');
    super(`The app couldn't pass this to Atelier (it said “${quote}”). Use the web app instead, or tell Claude.`);
    this.said = quote;
  }
}

/** Call one of Atelier's tools; app-only ui_* tools answer in structuredContent */
async function call(name, args = {}) {
  let r;
  try {
    r = await app.callServerTool({ name, arguments: args });
  } catch (e) {
    throw new Unreachable(e instanceof Error ? e.message : String(e));
  }
  if (r.isError) throw new Error(textOf(r).replace(/^Error:\s*/, '') || `${name} failed`);
  return r;
}

/** The tool result's own pictures, for when the widget can't fetch its own */
const picturesOf = r => (r?.content ?? []).filter(c => c.type === 'image' && c.data).map(c => `data:${c.mimeType ?? 'image/png'};base64,${c.data}`);

/** Tell Claude what happened, so it carries on without job_wait */
async function tellClaude(message, context) {
  try {
    if (context) await app.updateModelContext({ content: [{ type: 'text', text: context }] });
  } catch {
    // not every host keeps widget context; the message below says it anyway
  }
  await app.sendMessage({ role: 'user', content: [{ type: 'text', text: message }] });
}

function openLink(url) {
  app.openLink({ url }).catch(() => window.open(url, '_blank', 'noopener'));
}

function applyContext(ctx) {
  if (!ctx) return;
  const before = hostContext.displayMode;
  hostContext = { ...hostContext, ...ctx };
  document.documentElement.classList.toggle('fullscreen', hostContext.displayMode === 'fullscreen');
  if (before !== hostContext.displayMode) remeasure();
  for (const f of contextListeners) f(hostContext);
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}

/** Every frame of a scope, fetched in chunks through ui_frames */
async function loadFrames(args) {
  const frames = {};
  let meta;
  let offset = 0;
  for (let guard = 0; guard < 100; guard++) {
    const r = (await call('ui_frames', { ...args, offset })).structuredContent;
    meta ??= r.meta;
    for (const f of r.frames) ((frames[f.animation] ??= {})[f.direction] ??= [])[f.index] = f.url;
    if (r.next == null) break;
    offset = r.next;
  }
  return { meta, frames };
}

function useAsync(fn, deps) {
  const [state, setState] = useState({ loading: true });
  useEffect(() => {
    let live = true;
    setState({ loading: true });
    fn()
      .then(data => live && setState({ data }))
      .catch(e => live && setState({ error: e instanceof Error ? e : new Error(String(e)) }));
    return () => (live = false);
  }, deps);
  return state;
}

const Loading = ({ what = 'Loading' }) => html`<p class="muted">${what}…</p>`;

/** A load that failed; when the host couldn't reach Atelier, the result's own pictures stand in */
function Failed({ error, pictures = [] }) {
  if (!(error instanceof Unreachable)) return html`<p class="error-box">${error.message}</p>`;
  return html`<div class="stack">
    <p class="stale">
      The app couldn't pass this widget's calls to Atelier (it said “${error.said}”),
      so ${pictures.length ? "these are the result's own pictures" : 'there is nothing to show here'}. Open it in the web app for the full view.
    </p>
    ${pictures.map(src => html`<img class="fallback" src=${src} alt="" />`)}
  </div>`;
}

function useHostContext() {
  const [ctx, setCtx] = useState(hostContext);
  useEffect(() => {
    contextListeners.add(setCtx);
    setCtx(hostContext);
    return () => contextListeners.delete(setCtx);
  }, []);
  return ctx;
}

/**
 * Full screen and back, where the host offers it (Claude shows full screen in its side panel).
 * `invite` is the editors' bigger button while the widget is still inline.
 */
function FullscreenButton({ invite }) {
  const ctx = useHostContext();
  const [error, setError] = useState();
  if (!(ctx.availableDisplayModes ?? []).includes('fullscreen')) return null;
  const full = ctx.displayMode === 'fullscreen';
  if (invite && full) return null;
  const toggle = async () => {
    setError(undefined);
    try {
      const r = await app.requestDisplayMode({ mode: full ? 'inline' : 'fullscreen' });
      applyContext({ displayMode: r.mode });
      if (!full && r.mode !== 'fullscreen') setError("The app didn't open it in full screen.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return html`<span class="row">
    <button type="button" class=${invite ? 'primary' : 'link'} onClick=${toggle} title=${full ? 'Back into the conversation' : 'Open this in full screen'}>${full ? 'Exit full screen' : invite ?? 'Full screen'}</button>
    ${error && html`<span class="warn-text">${error}</span>`}
  </span>`;
}

function Header({ title, sub, webUrl, label = 'Open in the web app', extra }) {
  return html`<div class="w-head">
    <div>
      <strong>${title}</strong>
      ${sub && html`<span class="muted"> · ${sub}</span>`}
    </div>
    <div class="w-tools">
      ${extra}
      ${webUrl && html`<button type="button" class="link" onClick=${() => openLink(webUrl)}>${label}</button>`}
      <${FullscreenButton} />
    </div>
  </div>`;
}

/** A widget from earlier in the conversation whose subject has moved on */
function Superseded({ why }) {
  return html`<p class="stale">${why}</p>`;
}

// -----------------------------------------------------------------------------
// Views
// -----------------------------------------------------------------------------

function FramesView({ s, pictures }) {
  const frames = useAsync(() => loadFrames({ assetId: s.assetId, stage: s.stage, animation: s.animation, direction: s.direction }), [s.assetId, s.stage, s.animation, s.direction]);
  const state = useAsync(() => call('ui_state', { assetId: s.assetId }).then(r => r.structuredContent), [s.assetId]);
  const [pick, setPick] = useState({ animation: s.animation, direction: s.direction, key: 0 });
  const changed = state.data?.asset && s.version && state.data.asset.version !== s.version;
  return html`<div class="stack">
    <${Header} title=${s.assetId} sub=${[s.stage === 'raw' ? 'raw frames' : 'normalised frames', s.qa && `QA ${s.qa.status}`].filter(Boolean).join(' · ')} webUrl=${s.webUrl} />
    ${changed && html`<${Superseded} why="The asset has changed since this result: these are its frames now." />`}
    ${frames.loading && html`<${Loading} what="Loading frames" />`}
    ${frames.error && html`<${Failed} error=${frames.error} pictures=${pictures} />`}
    ${frames.data &&
    html`<${FramePlayer}
      key=${pick.key}
      meta=${frames.data.meta}
      frames=${frames.data.frames}
      pixel=${frames.data.meta.pixel}
      issues=${s.qa?.issues}
      initial=${pick}
    />`}
    ${s.qa && html`<details open=${s.qa.status !== 'pass'}><summary>QA: ${s.qa.status} (${s.qa.issues.length} issue(s))</summary><${IssueList} issues=${s.qa.issues} onPick=${where => {
      const [animation, direction] = where.split('/');
      setPick(p => ({ animation, direction, key: p.key + 1 }));
    }} /></details>`}
  </div>`;
}

function PickerView({ s, pictures }) {
  const state = useAsync(() => call('ui_state', { requestId: s.requestId, assetId: s.assetId, genId: s.genId }).then(r => r.structuredContent), [s.requestId, s.genId]);
  const cands = useAsync(() => call('ui_candidates', { assetId: s.assetId, genId: s.genId }).then(r => r.structuredContent), [s.assetId, s.genId]);
  const [sel, setSel] = useState(null);
  const [note, setNote] = useState('');
  const [done, setDone] = useState();
  const [error, setError] = useState();
  const [busy, setBusy] = useState(false);
  const stale = state.data?.superseded;
  const disabled = !!stale || !!done || busy;
  const where = s.target ? `${s.target.animation ?? 'stand'}/${s.target.direction ?? '—'}` : '';
  const submit = async none => {
    setBusy(true);
    setError(undefined);
    try {
      if (none) {
        await call('ui_request_submit', { id: s.requestId, cancel: true });
        setDone('None of these: told Claude.');
        await tellClaude(`None of the ${s.assetId} candidates (${s.genId}) will do.${note ? ` ${note}` : ''}`);
      } else if (s.requestId) {
        const r = (await call('ui_request_submit', { id: s.requestId, result: { index: sel, note: note || undefined } })).structuredContent;
        setDone(`Picked #${sel}: it's in raw/${r.result?.animation}/${r.result?.direction}.`);
        await tellClaude(`I picked candidate #${sel} for ${s.assetId}${note ? `: ${note}` : '.'}`, `Request ${s.requestId} done: candidate #${sel} of ${s.genId} is now ${r.result?.file}.`);
      } else {
        const r = await call('candidate_select', { assetId: s.assetId, genId: s.genId, index: sel });
        setDone(`Picked #${sel}.`);
        await tellClaude(`I picked candidate #${sel} for ${s.assetId}${note ? `: ${note}` : '.'}`, textOf(r).split('\n')[0]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return html`<div class="stack">
    <${Header} title=${`Pick a candidate for ${s.assetId}`} sub=${where && `goes to ${where}`} webUrl=${s.webUrl} label="Open in the gallery" />
    ${stale && html`<${Superseded} why=${stale} />`}
    ${cands.loading && html`<${Loading} what="Loading candidates" />`}
    ${cands.error && html`<${Failed} error=${cands.error} pictures=${pictures} />`}
    ${cands.data && html`<${CandidateGrid} images=${cands.data.images} selected=${sel ?? state.data?.picked ?? null} onSelect=${setSel} disabled=${disabled} pixel=${cands.data.pixel} />`}
    ${!stale &&
    !done &&
    html`<label>Note for Claude (optional)<textarea value=${note} onInput=${e => setNote(e.target.value)} placeholder="e.g. good silhouette, but make the shield bigger" /></label>
      <div class="row">
        <button type="button" class="primary" disabled=${!sel || disabled} onClick=${() => submit(false)}>Use candidate ${sel ?? ''}</button>
        ${s.requestId && html`<button type="button" class="danger" disabled=${disabled} onClick=${() => submit(true)}>None of these</button>`}
        <span class="muted">Click one, or press 1–${cands.data?.images.length ?? 'n'}.</span>
      </div>`}
    ${done && html`<p class="ok-box">${done}</p>`}
    ${error && html`<p class="error-box">${error}</p>`}
  </div>`;
}

function ReviewView({ s, pictures }) {
  const state = useAsync(() => call('ui_state', { requestId: s.requestId, assetId: s.assetId }).then(r => r.structuredContent), [s.requestId]);
  const frames = useAsync(() => loadFrames({ assetId: s.assetId, stage: s.stage }), [s.assetId, s.stage]);
  const [done, setDone] = useState();
  const stale = state.data?.superseded;
  const submit = async ({ decision, notes }) => {
    const r = (await call('ui_request_submit', { id: s.requestId, result: { decision, notes } })).structuredContent;
    const words = { approved: `Approved ${s.assetId}`, changes: `Changes requested on ${s.assetId}`, rejected: `Rejected ${s.assetId}` }[decision];
    setDone(`${words}.${r.result?.task ? ` Queued as task ${r.result.task}.` : ''}`);
    await tellClaude(`${words}${notes ? `: ${notes}` : '.'}`, `Review ${s.requestId} done: ${decision}${notes ? ` — ${notes}` : ''}.`);
  };
  return html`<div class="stack">
    <${Header} title=${`Review ${s.assetId}`} sub=${s.stage === 'raw' ? 'raw frames (not normalised yet)' : 'normalised frames'} webUrl=${s.webUrl} />
    ${stale && html`<${Superseded} why=${stale} />`}
    ${frames.loading && html`<${Loading} what="Loading frames" />`}
    ${frames.error && html`<${Failed} error=${frames.error} pictures=${pictures} />`}
    ${frames.data && html`<${FramePlayer} meta=${frames.data.meta} frames=${frames.data.frames} pixel=${frames.data.meta.pixel} />`}
    ${!stale && !done && html`<${ReviewControls} focus=${s.focus} onSubmit=${submit} webUrl=${s.webUrl} />`}
    ${done && html`<p class="ok-box">${done}</p>`}
  </div>`;
}

function QueueView({ s }) {
  const state = useAsync(() => call('ui_state', { taskIds: s.rows.map(r => r.id) }).then(r => r.structuredContent), [s.rows.map(r => r.id).join(',')]);
  const [done, setDone] = useState();
  const rows = s.rows.map(r => ({ ...r, status: state.data?.tasks?.[r.id] ?? r.status }));
  const stale = state.data && rows.every(r => r.status !== 'queued') ? 'None of these tasks is queued any more.' : undefined;
  const run = async (ids, budgetUsd) => {
    const r = (await call('ui_tasks_select', { ids, budgetUsd })).structuredContent;
    setDone(r.prompt);
    await tellClaude(r.prompt, `The user chose ${ids.length} task(s) for this run, now first in the queue: ${ids.join(', ')}.`);
  };
  return html`<div class="stack">
    <${Header} title="Queued tasks" sub=${s.run ? `run budget $${s.run.budgetUsd}` : ''} webUrl=${s.queueUrl} label="Open the Queue page" />
    ${stale && html`<${Superseded} why=${stale} />`}
    <${QueuePlan} rows=${rows} budgetUsd=${s.run?.budgetUsd} onRun=${run} disabled=${!!done || !!stale} />
    ${done && html`<p class="ok-box">Sent: “${done}”</p>`}
  </div>`;
}

function ObjectsView({ s, pictures }) {
  const objects = useAsync(() => call('ui_objects', { args: s.args }).then(r => r.structuredContent), [JSON.stringify(s.args)]);
  const [done, setDone] = useState();
  const extract = async ({ only, names }) => {
    const r = await call('extract_objects', { ...s.args, dryRun: false, only, names });
    const out = textOf(r);
    setDone(out);
    await tellClaude(`I cut out objects ${only.join(', ')} of ${s.assetId}${names ? ` as ${names.join(', ')}` : ''}.`, out);
  };
  return html`<div class="stack">
    <${Header} title=${`Objects in ${s.assetId}`} sub="dry run: tick the ones to keep" webUrl=${s.webUrl} />
    ${objects.loading && html`<${Loading} what="Finding objects" />`}
    ${objects.error && html`<${Failed} error=${objects.error} pictures=${pictures} />`}
    ${objects.data && !objects.data.objects.length && html`<p class="muted">No objects found.</p>`}
    ${objects.data?.objects.length > 0 && html`<${ObjectPicker} objects=${objects.data.objects} into=${s.args.into ?? 'assets'} onExtract=${extract} disabled=${!!done} pixel=${objects.data.pixel} />`}
    ${objects.data?.skipped.length > 0 && html`<details><summary class="muted">${objects.data.skipped.length} skipped</summary><ul class="muted">${objects.data.skipped.map(k => html`<li>${k.label}: ${k.reason}</li>`)}</ul></details>`}
    ${done && html`<pre class="ok-box">${done}</pre>`}
  </div>`;
}

function SpendView({ s }) {
  return html`<div class="stack">
    <${Header} title="Spend" sub="estimates in USD" webUrl=${s.webUrl} label="Open the dashboard" />
    <${SpendMeters} budget=${s.budget} />
  </div>`;
}

function BalanceView({ s }) {
  const [list, setList] = useState(s.list);
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    setBusy(true);
    try {
      const r = await call('usage_balance', s.provider ? { provider: s.provider } : {});
      if (r.structuredContent?.list) setList(r.structuredContent.list);
    } finally {
      setBusy(false);
    }
  };
  return html`<div class="stack">
    <${Header} title="Provider balances" extra=${html`<button type="button" disabled=${busy} onClick=${refresh}>Refresh</button>`} />
    <${BalanceList} list=${list} />
  </div>`;
}

function ExportView({ s, pictures }) {
  const bundle = useAsync(() => call('ui_export_preview', { assetId: s.assetId }).then(r => r.structuredContent), [s.assetId]);
  return html`<div class="stack">
    <${Header} title=${`${s.assetId} as the game sees it`} sub=${s.sheet} webUrl=${s.webUrl} label="Open the Export page" />
    ${s.warnings?.length > 0 && html`<ul class="warn-text">${s.warnings.map(w => html`<li>${w}</li>`)}</ul>`}
    ${bundle.loading && html`<${Loading} what="Loading the export" />`}
    ${bundle.error && html`<${Failed} error=${bundle.error} pictures=${pictures} />`}
    ${bundle.data && html`<${ExportPlayer} bundle=${bundle.data} />`}
  </div>`;
}

// -----------------------------------------------------------------------------
// Side-panel views (Phase 20): painting, posing and pointing, answered here
// -----------------------------------------------------------------------------

/** A human request as its editor needs it (ui_request), and whether it's still open */
function useRequest(id) {
  const req = useAsync(() => call('ui_request', { id }).then(r => r.structuredContent), [id]);
  const r = req.data;
  const stale = r && r.status !== 'pending' ? (r.status === 'done' ? 'Already answered.' : 'This request was cancelled.') : undefined;
  return { ...req, stale };
}

/** Say something to Claude only as context: for a result that needs no reply */
async function noteForClaude(context) {
  try {
    await app.updateModelContext({ content: [{ type: 'text', text: context }] });
  } catch {
    // not every host keeps widget context
  }
}

const Focus = ({ text }) => text && html`<p class="focus">${text}</p>`;

function MaskView({ s, pictures }) {
  const req = useRequest(s.requestId);
  const [done, setDone] = useState();
  const r = req.data;
  const submit = async ({ mask, note }) => {
    const m = (await call('ui_request_submit', { id: s.requestId, result: { mask, note } })).structuredContent.result;
    const share = `${Math.round(m.coverage * 100)}% painted`;
    setDone(`Saved ${m.mask} (${share}).`);
    await tellClaude(
      `I painted the area to change on ${s.assetId} (${s.at})${note ? `: ${note}` : '.'}`,
      `Request ${s.requestId} done: the mask is ${m.mask} (${share}; white = change). Pass it to edit_image as mask.`
    );
  };
  const cancel = async () => {
    await call('ui_request_submit', { id: s.requestId, cancel: true });
    setDone('Cancelled: told Claude.');
    await tellClaude(`I cancelled the mask for ${s.assetId}.`);
  };
  return html`<div class="stack">
    <${Header} title=${`Paint a mask on ${s.assetId}`} sub=${s.at} webUrl=${s.webUrl} />
    <${Focus} text=${s.focus} />
    ${req.stale && html`<${Superseded} why=${req.stale} />`}
    ${!req.stale && !done && html`<div class="row"><${FullscreenButton} invite="Paint in full screen" /></div>`}
    ${req.loading && html`<${Loading} what="Loading the frame" />`}
    ${req.error && html`<${Failed} error=${req.error} pictures=${pictures} />`}
    ${r &&
    !done &&
    html`<${MaskEditor}
      image=${r.image}
      width=${r.payload.width}
      height=${r.payload.height}
      label=${s.at}
      mask=${r.mask}
      disabled=${!!req.stale}
      onSubmit=${submit}
      onCancel=${cancel}
      maxZoomWidth=${420}
    />`}
    ${done && html`<p class="ok-box">${done}</p>`}
  </div>`;
}

function PoseView({ s, pictures }) {
  const req = useRequest(s.requestId);
  const [done, setDone] = useState();
  const [error, setError] = useState();
  const r = req.data;
  const save = async ({ poses, note }) => {
    const out = (await call('ui_request_submit', { id: s.requestId, result: { poses, note } })).structuredContent.result;
    setDone(`Saved the poses${out.changed.length ? ` (changed: ${out.changed.join(', ')})` : ''}.`);
    await tellClaude(
      `I placed the joints of ${s.assetId}${out.changed.length ? `, changing ${out.changed.join(', ')}` : ''}${note ? `: ${note}` : '.'}`,
      `Request ${s.requestId} done: rest poses saved for ${out.saved.join(', ') || 'no direction'}${out.changed.length ? ` (${out.changed.join(', ')} moved by hand, source "human"; the rest as they were)` : ' (none moved)'}.${out.redraw.length ? ` Frames drawn from the old joints: ${out.redraw.join(', ')}; redraw them with animate_from_skeleton if the change matters.` : ''}`
    );
  };
  const cancel = async () => {
    setError(undefined);
    try {
      await call('ui_request_submit', { id: s.requestId, cancel: true });
      setDone('Cancelled: told Claude.');
      await tellClaude(`I cancelled placing the joints of ${s.assetId}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return html`<div class="stack">
    <${Header} title=${`Place the joints of ${s.assetId}`} webUrl=${s.webUrl} />
    <${Focus} text=${s.focus} />
    ${req.stale && html`<${Superseded} why=${req.stale} />`}
    ${!req.stale && !done && html`<div class="row"><${FullscreenButton} invite="Pose in full screen" /></div>`}
    ${req.loading && html`<${Loading} what="Loading the stills" />`}
    ${req.error && html`<${Failed} error=${req.error} pictures=${pictures} />`}
    ${r &&
    !done &&
    html`<${PoseEditor}
      starts=${r.payload.poses}
      stills=${r.stills}
      motions=${r.motions}
      initialMotion=${r.payload.motion}
      disabled=${!!req.stale}
      preview=${body => call('ui_pose_preview', { id: s.requestId, ...body }).then(x => x.structuredContent)}
      save=${save}
      cancel=${cancel}
      maxZoomWidth=${hostContext.displayMode === 'fullscreen' ? 640 : 360}
    />`}
    ${error && html`<p class="error-box">${error}</p>`}
    ${done && html`<p class="ok-box">${done}</p>`}
  </div>`;
}

const markLine = m => `${m.id}. ${m.at} (${m.type === 'stroke' ? 'arrow' : m.type}): ${m.note || '(no note)'}`;

function AnnotateView({ s, pictures }) {
  const state = useAsync(() => call('ui_state', { requestId: s.requestId, assetId: s.assetId }).then(r => r.structuredContent), [s.requestId]);
  const frames = useAsync(() => loadFrames({ assetId: s.assetId, stage: s.stage }), [s.assetId, s.stage]);
  const [marks, setMarks] = useState([]);
  const [note, setNote] = useState('');
  const [done, setDone] = useState();
  const [error, setError] = useState();
  const [busy, setBusy] = useState(false);
  const stale = state.data?.superseded;
  const send = async () => {
    setBusy(true);
    setError(undefined);
    try {
      if (!marks.length && !note.trim()) throw new Error('Point at something, or write a note');
      await call('ui_request_submit', { id: s.requestId, result: { annotations: marks, note: note || undefined } });
      setDone(`Sent ${marks.length} mark(s).`);
      await tellClaude(
        [`I marked ${marks.length} thing(s) on ${s.assetId}${note ? `: ${note}` : '.'}`, ...marks.map(markLine)].join('\n'),
        `Request ${s.requestId} done. Positions are in the ${s.stage === 'raw' ? 'raw' : 'normalised'} frames' pixels; call job_wait with id "${s.requestId}" to see the marks drawn on their frames.`
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return html`<div class="stack">
    <${Header} title=${`Point it out on ${s.assetId}`} sub=${s.stage === 'raw' ? 'raw frames' : 'normalised frames'} webUrl=${s.webUrl} />
    <${Focus} text=${s.question} />
    ${stale && html`<${Superseded} why=${stale} />`}
    ${!stale && !done && html`<div class="row"><${FullscreenButton} invite="Mark in full screen" /></div>`}
    ${frames.loading && html`<${Loading} what="Loading frames" />`}
    ${frames.error && html`<${Failed} error=${frames.error} pictures=${pictures} />`}
    ${frames.data && html`<${MarkupEditor} frames=${frames.data.frames} start=${s.start} marks=${marks} onChange=${stale || done ? undefined : setMarks} pixel=${frames.data.meta.pixel} maxZoomWidth=${hostContext.displayMode === 'fullscreen' ? 560 : 360} />`}
    ${!stale &&
    !done &&
    html`<label>Note for Claude (optional)<textarea value=${note} onInput=${e => setNote(e.target.value)} placeholder="anything the marks don't say" /></label>
      <div class="row">
        <button type="button" class="primary" disabled=${busy} onClick=${send}>Send ${marks.length || ''} mark${marks.length === 1 ? '' : 's'}</button>
        <button type="button" class="danger" disabled=${busy} onClick=${async () => {
          try {
            await call('ui_request_submit', { id: s.requestId, cancel: true });
            setDone('Cancelled: told Claude.');
            await tellClaude(`I cancelled pointing things out on ${s.assetId}.`);
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          }
        }}>Cancel</button>
      </div>`}
    ${error && html`<p class="error-box">${error}</p>`}
    ${done && html`<p class="ok-box">${done}</p>`}
  </div>`;
}

function LookView({ s, pictures }) {
  const state = useAsync(() => call('ui_state', { requestId: s.requestId, assetId: s.assetId }).then(r => r.structuredContent), [s.requestId]);
  const frames = useAsync(() => loadFrames({ assetId: s.assetId, stage: s.stage }), [s.assetId, s.stage]);
  const [note, setNote] = useState('');
  const [done, setDone] = useState();
  const [error, setError] = useState();
  const first = s.annotations[0]?.at.split('/');
  const closed = state.data?.superseded;
  const seen = async () => {
    setError(undefined);
    try {
      await call('ui_request_submit', { id: s.requestId, result: { note: note || undefined } });
      setDone(note ? 'Sent your note.' : 'Closed.');
      // a note is worth a reply; "seen" alone isn't, so it only goes into Claude's context
      if (note.trim()) await tellClaude(`About your marks on ${s.assetId}: ${note}`, `Look request ${s.requestId} closed with a note.`);
      else await noteForClaude(`The user looked at your marks on ${s.assetId} (request ${s.requestId}) and closed them.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return html`<div class="stack">
    <${Header} title=${`Look at ${s.assetId}`} sub=${`${s.annotations.length} mark(s)`} webUrl=${s.webUrl} />
    <${Focus} text=${s.message} />
    ${frames.loading && html`<${Loading} what="Loading frames" />`}
    ${frames.error && html`<${Failed} error=${frames.error} pictures=${pictures} />`}
    ${frames.data && html`<${MarkupEditor} frames=${frames.data.frames} start=${first && { animation: first[0], direction: first[1], frame: Number(first[2]) }} marks=${s.annotations} pixel=${frames.data.meta.pixel} maxZoomWidth=${hostContext.displayMode === 'fullscreen' ? 560 : 360} />`}
    ${!closed &&
    !done &&
    html`<label>Reply (optional)<textarea value=${note} onInput=${e => setNote(e.target.value)} placeholder="e.g. 2 is fine, fix 1 and 3" /></label>
      <div class="row"><button type="button" class="primary" onClick=${seen}>${note.trim() ? 'Send reply' : 'Got it'}</button></div>`}
    ${error && html`<p class="error-box">${error}</p>`}
    ${done && html`<p class="ok-box">${done}</p>`}
  </div>`;
}

const VIEWS = { frames: FramesView, picker: PickerView, review: ReviewView, queue: QueueView, objects: ObjectsView, spend: SpendView, balance: BalanceView, export: ExportView, mask: MaskView, pose: PoseView, annotate: AnnotateView, look: LookView };

/** The latest tool result: it can arrive before Preact has run Root's effects, so it's kept here */
let latest;
const listeners = new Set();

function Root() {
  const [result, setResult] = useState(latest);
  useEffect(() => {
    listeners.add(setResult);
    if (latest) setResult(latest);
    return () => listeners.delete(setResult);
  }, []);
  if (!result) return html`<p class="muted">Waiting for Atelier…</p>`;
  if (result.isError) return html`<p class="error-box">${textOf(result)}</p>`;
  const s = result.structuredContent;
  const View = s && VIEWS[s.view];
  if (!View) return html`<pre class="muted">${textOf(result)}</pre>`;
  return html`<div class=${`widget${s.pixel === false ? ' smooth' : ''}`}><${View} key=${JSON.stringify(s).slice(0, 400)} s=${s} pictures=${picturesOf(result)} /></div>`;
}

app.ontoolresult = params => {
  latest = params;
  for (const f of listeners) f(params);
};
app.onhostcontextchanged = applyContext;

render(html`<${Root} />`, document.getElementById('app'));
app
  .connect()
  .then(() => {
    applyContext(app.getHostContext());
    reportSize();
  })
  .catch(e => {
    document.getElementById('app').textContent = `Atelier's widget couldn't reach the host: ${e instanceof Error ? e.message : e}`;
  });
