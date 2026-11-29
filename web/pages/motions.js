// The Motions page (SPEC §11, Phase 8): the game's and the library's 3D
// motions, a mannequin playing one (drawn by the same renderer the tools use),
// the motion on a character's projected skeleton in each direction, edits,
// and imports by dropping files.
import { h } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { apiHeaders } from '../session.js';
import { viewCamera } from '/render/camera.js';
import { render } from '/render/raster.js';
import { defaultBody, fk, mannequinMeshes, STAND } from '/render/humanoid.js';
import { slerp } from '/render/quat.js';

const html = htm.bind(h);

async function api(path, opts = {}) {
  const res = await fetch(`/api/${path}`, {
    method: opts.method ?? 'GET',
    headers: apiHeaders(opts.body !== undefined),
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `HTTP ${res.status}`), { status: res.status, data });
  return data;
}

const DIRECTIONS = ['s', 'sw', 'w', 'nw', 'n', 'ne', 'e', 'se'];
const YAW = { s: 0, sw: -45, w: -90, nw: -135, n: 180, ne: 135, e: 90, se: 45 };

/** The pose at a fractional frame, as core/motions.ts samples it */
function poseAt(m, frame) {
  const n = m.frames;
  const f = m.loop ? ((frame % n) + n) % n : Math.max(0, Math.min(n - 1, frame));
  const a = Math.floor(f);
  const b = m.loop ? (a + 1) % n : Math.min(n - 1, a + 1);
  const t = f - a;
  const rotations = {};
  for (const [bone, list] of Object.entries(m.rotations)) rotations[bone] = t ? slerp(list[a], list[b], t) : list[a];
  const ta = m.root.translation[a];
  const tb = m.root.translation[b];
  return { rotations, translation: ta.map((v, i) => v + (tb[i] - v) * t) };
}

const planted = (m, frame) => ['leftFoot', 'rightFoot'].filter(foot => m.contacts[foot].some(([a, b]) => Math.round(frame) % m.frames >= a && Math.round(frame) % m.frames <= b));

/** The mannequin at a frame, feet on the ground, as an RGBA image */
function mannequinAt(m, frame, { yaw, pitch, size }) {
  const body = defaultBody(1);
  const stand = fk(body, STAND);
  const pose = poseAt(m, frame);
  const t = pose.translation;
  let at = fk(body, pose.rotations, t);
  const feet = planted(m, frame);
  const ground = Math.min(...(feet.length ? feet : ['leftFoot', 'rightFoot']).map(f => at.pos[f][1] - stand.pos[f][1]));
  at = fk(body, pose.rotations, [t[0], t[1] - ground, t[2]]);
  const camera = viewCamera({ pitch, yaw, width: size, height: size, scale: (size * 0.78) / 1.9, origin: { x: size / 2, y: size * 0.88 }, radius: 3 });
  return render({ meshes: mannequinMeshes(body, at).map(x => ({ ...x, node: 0 })) }, camera, { passes: ['lit'], supersample: 2, light: { direction: [-0.4, 0.7, 0.6] } }).lit;
}

function paint(canvas, img) {
  if (!canvas || !img) return;
  canvas.width = img.width;
  canvas.height = img.height;
  canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
}

/** The nearest of the eight named directions to a yaw, for its button */
const nearestDirection = yaw => DIRECTIONS.reduce((best, d) => (Math.abs(((YAW[d] - yaw + 540) % 360) - 180) < Math.abs(((YAW[best] - yaw + 540) % 360) - 180) ? d : best), 's');

/** The mannequin playing the motion: drag across it to orbit (left and right turn it, up and down tilt the camera), or pick a direction */
function Mannequin({ motion, pitch, onPitch }) {
  const canvas = useRef();
  const [yaw, setYaw] = useState(YAW.se);
  const [playing, setPlaying] = useState(true);
  const [frame, setFrame] = useState(0);
  const drag = useRef();
  useEffect(() => {
    setFrame(0);
  }, [motion.id]);
  useEffect(() => {
    if (!playing) return;
    let raf;
    let last = performance.now();
    const tick = now => {
      setFrame(f => {
        const next = f + ((now - last) / 1000) * motion.fps;
        return motion.loop ? next % motion.frames : next >= motion.frames - 1 ? 0 : next;
      });
      last = now;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, motion]);
  useEffect(() => {
    paint(canvas.current, mannequinAt(motion, frame, { yaw, pitch, size: 240 }));
  }, [motion, frame, yaw, pitch]);
  const down = e => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, yaw, pitch };
  };
  const move = e => {
    const d = drag.current;
    if (!d) return;
    // dragging right brings the character's right side round towards you
    setYaw(Math.round((((d.yaw - (e.clientX - d.x) * 0.75) % 360) + 540) % 360) - 180);
    onPitch?.(Math.max(0, Math.min(80, Math.round(d.pitch + (e.clientY - d.y) * 0.4))));
  };
  const up = () => (drag.current = undefined);
  const named = nearestDirection(yaw);
  const exact = Math.abs(((YAW[named] - yaw + 540) % 360) - 180) < 1;
  return html`<div class="stack">
    <canvas class="checker orbit" ref=${canvas} width="240" height="240" title="Drag to orbit" onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${up}></canvas>
    <div class="row">
      <button onClick=${() => setPlaying(!playing)}>${playing ? 'Pause' : 'Play'}</button>
      <input type="range" min="0" max=${motion.frames - 1} step="1" value=${Math.floor(frame)} onInput=${e => (setPlaying(false), setFrame(Number(e.target.value)))} />
      <span class="muted mono">${Math.floor(frame)}/${motion.frames - 1}</span>
    </div>
    <div class="seg">${DIRECTIONS.map(d => html`<button class=${exact && d === named ? 'on' : ''} onClick=${() => setYaw(YAW[d])}>${d}</button>`)}</div>
    <span class="muted mono">yaw ${yaw}° · pitch ${pitch}°${exact ? '' : ` · near ${named}`}</span>
  </div>`;
}

const SEGMENTS = [
  ['NECK', 'NOSE'],
  ['LEFT SHOULDER', 'RIGHT SHOULDER'],
  ['LEFT SHOULDER', 'LEFT ELBOW'], ['LEFT ELBOW', 'LEFT ARM'],
  ['RIGHT SHOULDER', 'RIGHT ELBOW'], ['RIGHT ELBOW', 'RIGHT ARM'],
  ['LEFT HIP', 'RIGHT HIP'],
  ['LEFT HIP', 'LEFT KNEE'], ['LEFT KNEE', 'LEFT LEG'],
  ['RIGHT HIP', 'RIGHT KNEE'], ['RIGHT KNEE', 'RIGHT LEG'],
  ['NECK', 'LEFT SHOULDER'], ['NECK', 'RIGHT SHOULDER'],
];
const sideColour = (a, b) => (a.startsWith('LEFT') || b.startsWith('LEFT') ? '#2f8fff' : a.startsWith('RIGHT') || b.startsWith('RIGHT') ? '#ff7a2f' : '#2fbf71');

/** The motion on a character's projected skeleton, one panel per direction it has a rest pose in */
function OnCharacter({ motionId, character }) {
  const [shots, setShots] = useState({});
  const [error, setError] = useState();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setShots({});
    setError(undefined);
    (async () => {
      for (const direction of character.directions) {
        try {
          const r = await api(`motions/${encodeURIComponent(motionId)}/preview`, { method: 'POST', body: { assetId: character.id, direction } });
          const img = new Image();
          img.src = r.still;
          await img.decode().catch(() => {});
          if (live) setShots(s => ({ ...s, [direction]: { ...r, img } }));
        } catch (e) {
          if (live) setError(e.message);
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [motionId, character.id]);
  useEffect(() => {
    const t = setInterval(() => setTick(x => x + 1), 100);
    return () => clearInterval(t);
  }, []);
  return html`<div class="stack">
    ${error && html`<p class="error-box">${error}</p>`}
    <div class="row" style="flex-wrap:wrap;gap:12px">
      ${character.directions.map(d => {
        const s = shots[d];
        return html`<div class="stack" style="align-items:center">
          <canvas
            class="checker"
            width=${(s?.size.width ?? 64) * 3}
            height=${(s?.size.height ?? 64) * 3}
            ref=${c => {
              if (!c || !s) return;
              const k = 3;
              const ctx = c.getContext('2d');
              ctx.imageSmoothingEnabled = false;
              ctx.clearRect(0, 0, c.width, c.height);
              ctx.globalAlpha = 0.35;
              ctx.drawImage(s.img, 0, 0, c.width, c.height);
              ctx.globalAlpha = 1;
              const joints = s.frames[Math.floor((tick * s.fps) / 10) % s.frames.length];
              // far bones first, so a near limb is drawn over a far one
              const order = [...SEGMENTS].sort(([a1, b1], [a2, b2]) => ((joints[a1]?.z ?? 0) + (joints[b1]?.z ?? 0)) - ((joints[a2]?.z ?? 0) + (joints[b2]?.z ?? 0)));
              ctx.lineWidth = 3;
              for (const [a, b] of order) {
                if (!joints[a] || !joints[b]) continue;
                ctx.strokeStyle = sideColour(a, b);
                ctx.beginPath();
                ctx.moveTo((joints[a].x + 0.5) * k, (joints[a].y + 0.5) * k);
                ctx.lineTo((joints[b].x + 0.5) * k, (joints[b].y + 0.5) * k);
                ctx.stroke();
              }
            }}
          ></canvas>
          <span class="muted">${d}</span>
        </div>`;
      })}
    </div>
    <span class="muted">Moved on ${character.id}'s ${character.body ? 'measured body' : 'body from its rest poses'}, through the game's camera: what animate_from_skeleton { motion } sends PixelLab.</span>
  </div>`;
}

/** Undo, redo and revert: every edit is kept with the motion as it was imported */
function History({ m, where, history, onSaved, onDeleted, setError, inBoth }) {
  const [busy, setBusy] = useState(false);
  const step = async action => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api(`motions/${encodeURIComponent(m.id)}/history`, { method: 'POST', body: { action, where } });
      onSaved(r, `${r.notes.join('; ')}.`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    const from = where === 'library' ? 'the library, which every game on this machine shares' : 'this game';
    const stays = inBoth ? ` The ${where === 'project' ? "library's" : "game's"} copy stays.` : '';
    if (!confirm(`Delete "${m.id}" from ${from}? Its edit history goes too, and this can't be undone.${stays}`)) return;
    setBusy(true);
    setError(undefined);
    try {
      const r = await api(`motions/${encodeURIComponent(m.id)}`, { method: 'DELETE', body: { where } });
      onDeleted(r, [`Deleted ${m.id} from the ${r.where}.`, ...r.notes].join(' '));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const steps = history?.steps ?? [];
  const undone = history?.undone ?? [];
  return html`<div class="stack">
    <div class="row">
      <button disabled=${busy || !steps.length} onClick=${() => step('undo')} title=${steps.length ? `Undo: ${steps[steps.length - 1]}` : 'No edits to undo'}>Undo</button>
      <button disabled=${busy || !undone.length} onClick=${() => step('redo')} title=${undone.length ? `Redo: ${undone[0]}` : 'Nothing undone'}>Redo</button>
      <button disabled=${busy || !steps.length} onClick=${() => step('revert')} title="Back to the motion as imported. Redo puts the edits back one at a time.">Revert to original</button>
      <span style="flex:1"></span>
      <button class="danger" disabled=${busy} onClick=${remove} title=${`Delete it from ${where === 'library' ? 'the library' : 'this game'}`}>Delete</button>
    </div>
    ${steps.length
      ? html`<ol class="muted motion-history">${steps.map(s => html`<li>${s}</li>`)}</ol>`
      : html`<span class="muted">No edits since it was imported${undone.length ? ` (${undone.length} undone)` : ''}.</span>`}
  </div>`;
}

/** Blend into another motion, and write it out as a VRMA file */
function BlendExport({ m, others, onSaved, setError, setMessage }) {
  const [to, setTo] = useState('');
  const [frames, setFrames] = useState(Math.max(2, Math.round(m.fps / 3)));
  const [rootMotion, setRootMotion] = useState(false);
  const [busy, setBusy] = useState(false);
  const blend = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api('motions/blend', { method: 'POST', body: { from: m.id, to, frames } });
      onSaved(r, `Blended into ${to}: ${r.notes.join('; ')}.`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const vrma = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api(`motions/${encodeURIComponent(m.id)}/export`, { method: 'POST', body: { rootMotion } });
      const a = document.createElement('a');
      a.href = r.url;
      a.download = `${m.id}.vrma`;
      a.click();
      setMessage(html`Wrote <a href=${r.url} download=${`${m.id}.vrma`}>${r.file}</a> (${Math.round(r.bytes / 102.4) / 10} KB).${r.warnings.length ? ` ${r.warnings.join(' ')}` : ''}`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return html`<div class="stack">
    <div class="row">
      Blend into
      <select value=${to} onChange=${e => setTo(e.target.value)}>
        <option value="">(another motion)</option>
        ${others.filter(id => id !== m.id).map(id => html`<option value=${id}>${id}</option>`)}
      </select>
      over <input type="number" style="width:60px" min="2" max="120" value=${frames} onInput=${e => setFrames(Number(e.target.value))} /> frames
      <button disabled=${busy || !to} onClick=${blend} title="A transition motion of its own, landing on the phase of the next motion closest to this one's">Blend</button>
    </div>
    <div class="row">
      <button disabled=${busy} onClick=${vrma} title="A VRM Animation file (three-vrm, UniVRM, VRoid, Blender's VRM add-on)">Download VRMA</button>
      <label class="row"><input type="checkbox" checked=${rootMotion} onChange=${e => setRootMotion(e.target.checked)} /> with its travel</label>
    </div>
  </div>`;
}

/** Meshy's library: search it, pick up to ten, and queue their import for Claude (paid) */
function MeshyPicker({ setError, setMessage }) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [found, setFound] = useState();
  const [picked, setPicked] = useState([]);
  const [shown, setShown] = useState();
  const [into, setInto] = useState('library');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      const q = new URLSearchParams({ search, category, limit: '80' });
      api(`motions/meshy?${q}`).then(setFound, e => setError(e.message));
    }, 200);
    return () => clearTimeout(t);
  }, [search, category]);
  const toggle = c => setPicked(p => (p.some(x => x.id === c.id) ? p.filter(x => x.id !== c.id) : p.length >= 10 ? p : [...p, c]));
  const cost = picked.length ? 0.2 + 0.12 * picked.length : 0;
  const queue = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const ids = picked.map(c => c.id);
      const t = await api('tasks', {
        method: 'POST',
        body: {
          kind: 'note',
          title: `Import ${picked.length} Meshy motion${picked.length > 1 ? 's' : ''}: ${picked.map(c => c.name).join(', ')}`.slice(0, 120),
          instructions: `Import these clips from Meshy's library into the ${into}: motion_import { meshy: [${ids.join(', ')}]${into === 'project' ? ", into: 'project'" : ''} } (about $${cost.toFixed(2)} through fal). Then motion_get each meshy-<id> and say whether it loops cleanly (motion_edit { cycle: true } if it doesn't).`,
          status: 'queued',
        },
      });
      setPicked([]);
      setMessage(html`Queued for Claude: <a href=${`#/task/${t.id}`}>${t.title}</a>.`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return html`<div class="card stack">
    <strong>Meshy's library</strong>
    <span class="muted">${found ? `${found.total} humanoid clips` : 'Loading…'}, free to look through. Importing is paid through fal: $0.20 a call plus $0.12 a clip, up to 10 a call.</span>
    <div class="row">
      <input placeholder="Search: walk carry, sword…" value=${search} onInput=${e => setSearch(e.target.value)} />
      <select value=${category} onChange=${e => setCategory(e.target.value)}>
        <option value="">All</option>
        ${(found?.categories ?? []).map(c => html`<option value=${c}>${c}</option>`)}
      </select>
    </div>
    <div class="stack motion-list meshy-list">
      ${(found?.clips ?? []).map(
        c => html`<label class="row meshy-clip" onMouseEnter=${() => setShown(c)}>
          <input type="checkbox" checked=${picked.some(x => x.id === c.id)} disabled=${!picked.some(x => x.id === c.id) && picked.length >= 10} onChange=${() => toggle(c)} />
          <span><strong>${c.name.replace(/_/g, ' ')}</strong> <span class="muted">${c.subcategory} · ${c.id}${c.imported ? ` · have it (${c.imported})` : ''}</span></span>
        </label>`
      )}
      ${found && found.total > found.clips.length && html`<span class="muted">${found.total - found.clips.length} more: search to narrow it.</span>`}
    </div>
    ${shown?.preview && html`<img class="meshy-preview" src=${shown.preview} alt=${shown.name} loading="lazy" />`}
    ${picked.length > 0 &&
    html`<div class="row">
      <label class="row">Into <select value=${into} onChange=${e => setInto(e.target.value)}><option value="library">the library</option><option value="project">this game</option></select></label>
      <button class="primary" disabled=${busy} onClick=${queue}>Queue ${picked.length} for Claude (about $${cost.toFixed(2)})</button>
    </div>`}
  </div>`;
}

function Editor({ m, where, onSaved, setError }) {
  const [trim, setTrim] = useState([0, m.frames - 1]);
  const [blend, setBlend] = useState(Math.min(6, Math.floor(m.frames / 4)));
  const [speed, setSpeed] = useState(1);
  const [seconds, setSeconds] = useState(Math.round(((m.loop ? m.frames : m.frames - 1) / m.fps) * 100) / 100);
  const [tags, setTags] = useState(m.tags.join(' '));
  const [saveAs, setSaveAs] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setTrim([0, m.frames - 1]);
    setTags(m.tags.join(' '));
  }, [m.id, m.frames]);
  const edit = async (body, what) => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api(`motions/${encodeURIComponent(m.id)}/edit`, { method: 'POST', body: { where, ...body, ...(saveAs ? { saveAs } : {}) } });
      onSaved(r, `${what}: ${r.notes.join('; ') || 'saved'}.`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const num = (v, set, i) => html`<input type="number" style="width:70px" value=${v[i]} onInput=${e => set(v.map((x, j) => (j === i ? Number(e.target.value) : x)))} />`;
  return html`<div class="stack">
    <div class="row">Trim frames ${num(trim, setTrim, 0)} to ${num(trim, setTrim, 1)} <button disabled=${busy} onClick=${() => edit({ trim }, 'Trimmed')}>Trim</button></div>
    <div class="row">
      <button disabled=${busy} onClick=${() => edit({ cycle: true }, 'One cycle')} title="Find the whole cycle whose pose comes back closest, keep it, and spread what's left of the seam across it">One cycle</button>
      <span class="muted">the way to make a walk loop</span>
    </div>
    <div class="row">
      Loop, cross-fading <input type="number" style="width:60px" min="0" value=${blend} onInput=${e => setBlend(Number(e.target.value))} /> frames
      <button disabled=${busy} onClick=${() => edit({ loop: blend }, 'Looped')}>Loop</button>
    </div>
    <div class="row">
      Speed <input type="number" style="width:70px" step="0.1" min="0.1" value=${speed} onInput=${e => setSpeed(Number(e.target.value))} />×
      <button disabled=${busy || speed === 1} onClick=${() => edit({ speed }, 'Speed')}>Apply</button>
      Lasts <input type="number" style="width:70px" step="0.05" min="0.1" value=${seconds} onInput=${e => setSeconds(Number(e.target.value))} /> s
      <button disabled=${busy || !(seconds > 0)} onClick=${() => edit({ duration: seconds }, 'Retimed')}>Apply</button>
    </div>
    <div class="row">
      <button disabled=${busy} onClick=${() => edit({ mirror: true }, 'Mirrored')} title="Swap left and right">Mirror</button>
      <button disabled=${busy} onClick=${() => edit({ turn: 'front' }, 'Turned')} title="Face +Z (the camera, for s) on its first frame">Face front</button>
      <button disabled=${busy} onClick=${() => edit({ inPlace: !m.root.inPlace }, m.root.inPlace ? 'Travel put back' : 'In place')}>${m.root.inPlace ? 'Put travel back' : 'In place'}</button>
    </div>
    <div class="row">Tags <input value=${tags} onInput=${e => setTags(e.target.value)} placeholder="walk loop" /> <button disabled=${busy} onClick=${() => edit({ tags: tags.split(/\s+/).filter(Boolean) }, 'Tagged')}>Save tags</button></div>
    <label class="row">Save edits as <input value=${saveAs} onInput=${e => setSaveAs(e.target.value)} placeholder="(this motion)" /></label>
  </div>`;
}

function Importer({ onImported, setError }) {
  const [into, setInto] = useState('library');
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  // files whose motion id is taken where they're going: replace it, keep both, or skip
  const [conflicts, setConflicts] = useState([]);
  const send = async (body, done, clashes) => {
    try {
      const r = await api('motions/import', { method: 'POST', body });
      done.push(`${r.motion.id} (${r.rig})${r.notes.length ? `: ${r.notes.join(' ')}` : ''}`);
    } catch (e) {
      if (e.status === 409 && e.data?.exists) clashes.push({ body, exists: e.data.exists });
      else setError(`${body.name}: ${e.message}`);
    }
  };
  const take = async files => {
    setBusy(true);
    setError(undefined);
    const done = [];
    const clashes = [];
    for (const file of files) {
      try {
        const data = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result);
          r.onerror = () => reject(r.error);
          r.readAsDataURL(file);
        });
        await send({ name: file.name, data, into }, done, clashes);
      } catch (e) {
        setError(`${file.name}: ${e.message}`);
      }
    }
    setBusy(false);
    setConflicts(c => [...c, ...clashes]);
    if (done.length) onImported(`Imported ${done.join('; ')}.`);
  };
  const resolve = async (conflict, how) => {
    setConflicts(c => c.filter(x => x !== conflict));
    if (how === 'skip') return;
    setBusy(true);
    setError(undefined);
    const done = [];
    const clashes = [];
    const { id, where, free } = conflict.exists;
    await send({ ...conflict.body, into: where, ...(how === 'replace' ? { id, overwrite: true } : { id: free }) }, done, clashes);
    setBusy(false);
    setConflicts(c => [...c, ...clashes]);
    if (done.length) onImported(`${how === 'replace' ? 'Replaced' : 'Imported'} ${done.join('; ')}.`);
  };
  return html`<div
    class=${`card stack motion-drop ${over ? 'over' : ''}`}
    onDragOver=${e => (e.preventDefault(), setOver(true))}
    onDragLeave=${() => setOver(false)}
    onDrop=${e => (e.preventDefault(), setOver(false), take([...e.dataTransfer.files]))}
  >
    <strong>Import</strong>
    <span class="muted">Drop BVH, FBX, GLB, VRMA or SMPL (.npz) files here, or</span>
    <input type="file" multiple accept=".bvh,.fbx,.glb,.gltf,.vrma,.npz" disabled=${busy} onChange=${e => take([...e.target.files])} />
    <label class="row">Into
      <select value=${into} onChange=${e => setInto(e.target.value)}>
        <option value="library">the library (every game)</option>
        <option value="project">this game</option>
      </select>
    </label>
    ${busy && html`<span class="muted">Importing…</span>`}
    ${conflicts.map(c => html`<div class="notice ask stack">
      <span><strong>${c.body.name}</strong>: "${c.exists.id}" is already in ${c.exists.where === 'library' ? 'the library' : 'this game'}. Replacing it drops its edits and their history (Revert to original undoes edits and keeps them).</span>
      <div class="row">
        <button disabled=${busy} onClick=${() => resolve(c, 'replace')}>Replace it</button>
        <button disabled=${busy} onClick=${() => resolve(c, 'both')}>Keep both, as ${c.exists.free}</button>
        <button disabled=${busy} onClick=${() => resolve(c, 'skip')}>Skip</button>
      </div>
    </div>`)}
  </div>`;
}

export function MotionsPage() {
  const [list, setList] = useState();
  const [sel, setSel] = useState();
  const [detail, setDetail] = useState();
  const [search, setSearch] = useState('');
  const [character, setCharacter] = useState('');
  const [error, setError] = useState();
  const [message, setMessage] = useState();
  const [pitch, setPitch] = useState(30);
  const [fetches, setFetches] = useState(0);
  /** the list; pick: choose the first motion (none chosen, or the chosen one was deleted) */
  const load = async (pick = !sel) => {
    try {
      const r = await api('motions');
      setList(r);
      if (pick) setSel(r.motions[0]?.id);
    } catch (e) {
      setError(e.message);
    }
  };
  useEffect(() => {
    load();
    api('status').then(() => {}, () => {});
  }, []);
  useEffect(() => {
    if (!sel) return setDetail(undefined);
    api(`motions/${encodeURIComponent(sel)}`).then(setDetail, e => setError(e.message));
  }, [sel, fetches]);
  const shown = useMemo(() => (list?.motions ?? []).filter(m => `${m.id} ${m.name} ${m.tags.join(' ')}`.toLowerCase().includes(search.toLowerCase())), [list, search]);
  if (!list) return html`<p class="muted">Loading…</p>`;
  const m = detail?.motion;
  // in both: the game's copy is the one edited and deleted
  const inBoth = list.motions.find(x => x.id === m?.id)?.where === 'both';
  const where = detail?.where;
  const saved = (r, msg) => (setMessage(msg), setSel(r.motion.id), setDetail({ ...detail, motion: r.motion, where: r.where, history: r.history, seam: r.seam }), load(false));
  const chars = list.characters;
  const char = chars.find(c => c.id === character);
  return html`
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <h1 style="margin:0">Motions</h1>
      <span class="muted mono" title="Shared by every game on this machine">${list.library}</span>
    </div>
    <p class="muted" style="margin-top:0">3D motions any character can play: this game's own, and the library shared by every game (copied into the game when one is used). Everything here is free.</p>
    ${message && html`<div class="notice">${message}</div>`}
    ${error && html`<p class="error-box">${error}</p>`}
    <div class="row" style="align-items:flex-start;gap:16px;flex-wrap:wrap">
      <div class="card stack" style="min-width:260px;max-width:320px">
        <input placeholder="Search" value=${search} onInput=${e => setSearch(e.target.value)} />
        <div class="stack motion-list">
          ${shown.map(x => html`<button class=${x.id === sel ? 'on' : ''} onClick=${() => setSel(x.id)} title=${x.source.license ?? ''}>
            <strong>${x.id}</strong> <span class="muted">${x.seconds} s${x.loop ? ' · loop' : ''} · ${x.where}</span>
            ${!x.source.redistributable && html`<span class="warn-text"> · not redistributable</span>`}
          </button>`)}
          ${!shown.length && html`<span class="muted">No motions yet: import some below, or ask Claude (motion_import).</span>`}
        </div>
        <${Importer} setError=${setError} onImported=${msg => (setMessage(msg), load())} />
        <${MeshyPicker} setError=${setError} setMessage=${setMessage} />
      </div>
      ${m &&
      html`<div class="card stack">
        <div class="row" style="justify-content:space-between">
          <strong>${m.name || m.id}</strong>
          <span class="muted">${m.frames} frames at ${m.fps} fps${m.loop ? `, loops (seam ${detail.seam})` : ''} · ${detail.where}</span>
        </div>
        <span class="muted">From ${m.source.kind}${m.source.file ? ` ${m.source.file}` : ''}${m.source.license ? `: ${m.source.license}` : ''}</span>
        <div class="row" style="align-items:flex-start;gap:16px;flex-wrap:wrap">
          <${Mannequin} motion=${m} pitch=${pitch} onPitch=${setPitch} />
          <div class="stack" style="min-width:300px">
            <label class="row">Camera pitch <input type="range" min="0" max="80" value=${pitch} onInput=${e => setPitch(Number(e.target.value))} /> ${pitch}°</label>
            <span class="muted">Contacts: left ${JSON.stringify(m.contacts.leftFoot)}, right ${JSON.stringify(m.contacts.rightFoot)}</span>
            <${Editor} m=${m} where=${where} setError=${setError} onSaved=${saved} />
            <${BlendExport} m=${m} others=${list.motions.map(x => x.id)} setError=${setError} setMessage=${setMessage} onSaved=${saved} />
            <${History}
              m=${m}
              where=${where}
              inBoth=${inBoth}
              history=${detail.history}
              setError=${setError}
              onSaved=${saved}
              onDeleted=${(r, msg) => {
                setMessage(msg);
                // a game's copy deleted with the library's still there: show the library's
                if (inBoth) {
                  setFetches(x => x + 1);
                  load(false);
                } else load(true);
              }}
            />
          </div>
        </div>
        <div class="row">
          <label class="row">On a character
            <select value=${character} onChange=${e => setCharacter(e.target.value)}>
              <option value="">(choose one with rest poses)</option>
              ${chars.map(c => html`<option value=${c.id}>${c.id}</option>`)}
            </select>
          </label>
        </div>
        ${char && html`<${OnCharacter} motionId=${m.id} character=${char} key=${`${m.id}/${char.id}`} />`}
      </div>`}
    </div>
  `;
}
