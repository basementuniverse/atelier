import { useEffect, useState } from 'preact/hooks';
import { html, api, useApi } from '../components/core.js';
import { poseSegments, PoseEditor, queueRedraws, motionProgress, near } from '../components/pose-editor.js';

/** A track's value at a progress, linear between stops (the server eases them; this is for the sliders) */
export function trackAt(track, p) {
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
export function MiniPose({ joints, box, size = 64, contact }) {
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
export function MotionStrip({ skeleton, view, draft, onDraft, preview, onSaved }) {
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

/** #/studio/joints/<asset>: the skeleton editor and the keyframe strip, from the Asset page */
export function RigPage({ assetId }) {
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

// Asset editor: playback, onion skin, pivot / baseline / attachment points, QA
