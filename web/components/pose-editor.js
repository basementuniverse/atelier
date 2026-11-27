import { useEffect, useRef, useState } from 'preact/hooks';
import { html, api } from './core.js';

/** Left is blue and right orange, as on Atelier's skeleton sheets */
export const SIDES = { LEFT: '#2f8fff', RIGHT: '#ff7a2f', CENTRE: '#2fbf71' };
export const jointColour = label => (/\bLEFT\b/.test(label) ? SIDES.LEFT : /\bRIGHT\b/.test(label) ? SIDES.RIGHT : SIDES.CENTRE);

export function poseSegments(joints) {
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
  // a quadruped's (Phase 18): back, neck, head, tail and four legs
  add(joints.HIPS, joints.WITHERS, SIDES.CENTRE);
  add(joints.WITHERS, joints.HEAD, SIDES.CENTRE);
  add(joints.HEAD, joints.NOSE, SIDES.CENTRE);
  add(joints.HIPS, joints['TAIL TIP'], SIDES.CENTRE);
  for (const side of ['LEFT', 'RIGHT']) {
    add(joints.WITHERS, joints[`FRONT ${side} SHOULDER`], SIDES[side]);
    add(joints[`FRONT ${side} SHOULDER`], joints[`FRONT ${side} KNEE`], SIDES[side]);
    add(joints[`FRONT ${side} KNEE`], joints[`FRONT ${side} PAW`], SIDES[side]);
    add(joints.HIPS, joints[`HIND ${side} HIP`], SIDES[side]);
    add(joints[`HIND ${side} HIP`], joints[`HIND ${side} KNEE`], SIDES[side]);
    add(joints[`HIND ${side} KNEE`], joints[`HIND ${side} PAW`], SIDES[side]);
  }
  return out;
}

/** Every left joint moved to where its right joint is, and back: the mistake an estimate of a turned figure can make */
export function swapSides(joints) {
  const other = label => label.replace(/\b(LEFT|RIGHT)\b/, s => (s === 'LEFT' ? 'RIGHT' : 'LEFT'));
  return Object.fromEntries(Object.entries(joints).map(([label, j]) => [label, joints[other(label)] ?? j]));
}

export const samePose = (a, b) => Object.keys(a).every(k => Math.abs(a[k].x - b[k].x) < 0.01 && Math.abs(a[k].y - b[k].y) < 0.01);

/** A pose request: the skeleton editor, answering Claude */
export function PoseRequest({ req, disabled, onSubmitted }) {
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
export function PoseEditor({ starts, stills, motions, initialMotion, disabled, preview: runPreview, save, cancel, saveLabel = 'Save poses', draft, onView, notePlaceholder }) {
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

// Joints and motions from the Asset page (Phase 6): applied now, redraws queued

/** Queue one pose task per animation whose frames were drawn from what changed */
export async function queueRedraws(groups, why) {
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

export const motionProgress = (i, frames, mode) => (mode === 'repeat' ? i / frames : frames > 1 ? i / (frames - 1) : 0);
export const near = (a, b) => Math.abs(a - b) < 1e-6;
