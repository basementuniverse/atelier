import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { fmtUsd } from '../ui/common.js';
import { html, useApi } from './core.js';
import { loadImages, beginViewerDraw, drawChecker } from './viewer.js';
import { SaveTemplate, TemplatePicker } from './templates.js';

export const TASK_KINDS = {
  edit: 'Change existing frames',
  regenerate: 'Redo an animation or a direction',
  animate: 'Add an animation',
  variations: 'More options to pick from',
  reference: 'Cut out, vary or turn a reference image',
  pose: 'Joints or a motion changed: redraw',
  brief: 'A new asset',
  note: 'Anything else, in words',
};
export const TASK_MODES = {
  auto: 'Generate, normalise and QA, then leave it for review',
  candidates: 'Stop at a pick: generate variations for you to choose from',
  plan: 'Spend nothing: write a plan and an estimate first',
};
export const STATUS_LABEL = { draft: 'draft', queued: 'queued', claimed: 'in progress', review: 'to review', done: 'done', blocked: 'Claude asks', cancelled: 'cancelled' };

/** The words to paste into a conversation for these tasks */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function TaskRows({ tasks, selectable, selected, onToggle, draggable, onMove }) {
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

/** The animations a brief asks for: name, frames, fps and beats, or a skeleton motion to follow */
export function BriefAnimations({ value, onChange, motions = [] }) {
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
export function CompareViewer({ pairs, pixel }) {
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
export function TaskForm({ initial, assets, others, onSave, saving, isNew, status }) {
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
  // a template (Phase 16) fills in what the form leaves empty, its instructions first
  const fromTemplate = t =>
    setF(prev => ({
      ...prev,
      kind: t.kind ?? (t.animations.length ? 'brief' : prev.kind),
      title: prev.title || `${t.title}${prev.assetId ? `: ${prev.assetId}` : ''}`,
      instructions: [t.instructions, prev.instructions].map(s => s?.trim()).filter(Boolean).join('\n\n'),
      scope: {
        ...prev.scope,
        stage: t.scope?.stage ?? prev.scope.stage,
        animation: t.scope?.animation ?? prev.scope.animation,
        directions: t.scope?.directions ? t.scope.directions.filter(d => !dirs.length || dirs.includes(d)) : prev.scope.directions,
      },
      animations: t.animations.length ? t.animations : prev.animations,
      mode: t.policy?.mode ?? prev.mode,
      maxUsd: t.policy?.maxUsd ?? prev.maxUsd,
    }));
  /** the form as a template: what's not about one asset */
  const asTemplate = () => ({
    kind: f.kind,
    instructions: f.instructions,
    ...(f.assetId && (sc.animation || sc.directions.length || sc.stage !== 'frames')
      ? { scope: { stage: sc.stage, ...(sc.animation ? { animation: sc.animation } : {}), ...(sc.directions.length ? { directions: sc.directions } : {}) } }
      : {}),
    ...(f.kind === 'brief' ? { animations: f.animations.filter(a => a.name) } : {}),
    ...(f.mode || f.maxUsd !== '' ? { policy: { ...(f.mode ? { mode: f.mode } : {}), ...(f.maxUsd !== '' ? { maxUsd: Number(f.maxUsd) } : {}) } } : {}),
  });
  return html`<div class="card stack task-form">
    ${isNew && html`<${TemplatePicker} filter=${t => !t.recipe || t.instructions} onPick=${fromTemplate} />`}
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
      <${SaveTemplate} body=${asTemplate} />
    </div>
  </div>`;
}

/** A task's fields as the form edits them */
export function formOf(t, query = {}) {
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

export function FramePair({ pair, pixel }) {
  return html`<div class="pair">
    <div class="muted">${pair.key}</div>
    ${pair.before.length > 0 && html`<div class="row strip-mini"><span class="muted lbl">before</span>${pair.before.map(src => html`<img class=${`checker${pixel ? ' pix' : ''}`} src=${src} alt="" />`)}</div>`}
    <div class="row strip-mini"><span class="muted lbl">${pair.before.length ? 'after' : 'now'}</span>${pair.now.map(src => html`<img class=${`checker${pixel ? ' pix' : ''}`} src=${src} alt="" />`)}</div>
  </div>`;
}
