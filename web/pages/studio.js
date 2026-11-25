// Character Studio (#/studio/<kit>, Phase 13): a kit's bodies, slots and parts on the left; a live
// villager in the middle, playing any animation and direction, rolled at random; the selected
// part's z per direction, offset and rules on the right; below, every part in every direction,
// flagged where the last sweep found something, with Fix this.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { html, api, useApi, fmtTime } from '../components/core.js';
import { RecipeButton, useRecipes } from '../components/workflow.js';

const ZOOM = 2;

function loadImage(src) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** Images by URL, loaded once */
function useImages(urls) {
  const [images, setImages] = useState(new Map());
  const key = urls.join('|');
  useEffect(() => {
    let live = true;
    const missing = urls.filter(u => u && !images.has(u));
    if (!missing.length) return;
    Promise.all(missing.map(loadImage)).then(list => {
      if (!live) return;
      setImages(prev => {
        const next = new Map(prev);
        missing.forEach((u, i) => next.set(u, list[i]));
        return next;
      });
    });
    return () => (live = false);
  }, [key]);
  return images;
}

/** A random villager by the kit's rules, as KitSprite.roll does */
function roll(kit, body) {
  const parts = [];
  const replacements = new Set(Object.values(kit.rules.underHat ?? {}));
  for (const [slot, s] of Object.entries(kit.slots)) {
    if (Math.random() > (s.chance ?? 0.6)) continue;
    const options = Object.keys(kit.parts).filter(p => kit.parts[p].slot === slot && !replacements.has(p));
    const allowed = options.filter(p => !(kit.rules.excludes ?? []).some(g => g.includes(p) && g.some(q => q !== p && parts.includes(q))));
    if (allowed.length) parts.push(allowed[Math.floor(Math.random() * allowed.length)]);
  }
  return { body: body ?? kit.bodies[Math.floor(Math.random() * kit.bodies.length)].id, parts };
}

function withUnderHat(kit, parts) {
  const clipping = new Set(parts.flatMap(p => kit.slots[kit.parts[p]?.slot]?.clips ?? []));
  return parts.map(p => (clipping.has(kit.parts[p]?.slot) && kit.rules.underHat?.[p] ? kit.rules.underHat[p] : p));
}

/** A part's image with what clips it (a hat over hair) removed above the clipper's lowest row */
function clippedImage(img, clippers) {
  if (!clippers.length) return img;
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  for (const hat of clippers) {
    const h = document.createElement('canvas');
    h.width = hat.width;
    h.height = hat.height;
    const hg = h.getContext('2d');
    hg.drawImage(hat, 0, 0);
    const data = hg.getImageData(0, 0, h.width, h.height).data;
    for (let x = 0; x < Math.min(c.width, h.width); x++) {
      let brim = -1;
      for (let y = h.height - 1; y >= 0; y--) if (data[(y * h.width + x) * 4 + 3] > 127) { brim = y; break; }
      if (brim > 0) g.clearRect(x, 0, 1, brim);
    }
  }
  return c;
}

/** Draw one villager frame: parts below zero, the body, then parts above, each at the head's anchor */
function drawVillager(ctx, kit, body, villager, animation, direction, frame, images, alpha = 1) {
  const dir = body.animations[animation]?.directions[direction];
  const url = dir?.frames[frame];
  const bodyImg = url && images.get(url);
  if (!bodyImg) return;
  const anchor = dir.anchors?.[frame];
  const parts = withUnderHat(kit, villager.parts).filter(p => kit.parts[p]?.images[direction]);
  const sorted = [...parts].sort((a, b) => kit.parts[a].z[direction] - kit.parts[b].z[direction]);
  const flipped = !!kit.mirror[direction];
  const neck = { x: flipped ? kit.partCanvas.width - kit.neck.x : kit.neck.x, y: kit.neck.y };
  ctx.globalAlpha = alpha;
  const drawPart = p => {
    const part = kit.parts[p];
    const slot = kit.slots[part.slot];
    let img = images.get(part.images[direction]);
    if (!img) return;
    const clippers = parts.filter(q => (kit.slots[kit.parts[q].slot].clips ?? []).includes(part.slot)).map(q => images.get(kit.parts[q].images[direction])).filter(Boolean);
    img = clippedImage(img, clippers);
    const at = slot.joint ? dir.joints?.[slot.joint]?.[frame] : anchor;
    if (!at) return;
    const scale = slot.joint ? 1 / kit.headScale : (body.locked ? 1 : anchor.scale) / kit.headScale;
    const off = part.offset ?? { x: 0, y: 0 };
    ctx.save();
    ctx.translate(at.x, at.y);
    ctx.rotate(((slot.joint ? 0 : anchor.rotation) * Math.PI) / 180);
    ctx.scale(scale, scale);
    ctx.drawImage(img, -(neck.x - (flipped ? -off.x : off.x)), -(neck.y - off.y));
    ctx.restore();
  };
  for (const p of sorted.filter(p => kit.parts[p].z[direction] < 0)) drawPart(p);
  ctx.drawImage(bodyImg, 0, 0);
  for (const p of sorted.filter(p => kit.parts[p].z[direction] >= 0)) drawPart(p);
  ctx.globalAlpha = 1;
}

function Stage({ kit, villager, animation, direction, frame, onion, images, showAnchor }) {
  const ref = useRef();
  const body = kit.bodies.find(b => b.id === villager.body) ?? kit.bodies[0];
  useEffect(() => {
    const c = ref.current;
    if (!c || !body) return;
    c.width = body.canvas.width * ZOOM;
    c.height = body.canvas.height * ZOOM;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = !document.documentElement.dataset.render || document.documentElement.dataset.render !== 'pixel';
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.save();
    ctx.scale(ZOOM, ZOOM);
    const count = body.animations[animation]?.directions[direction]?.frames.length ?? 0;
    if (onion && count > 1) drawVillager(ctx, kit, body, villager, animation, direction, (frame + count - 1) % count, images, 0.3);
    drawVillager(ctx, kit, body, villager, animation, direction, frame, images);
    const a = body.animations[animation]?.directions[direction]?.anchors?.[frame];
    if (showAnchor && a) {
      ctx.strokeStyle = '#b88cf6';
      ctx.lineWidth = 1 / ZOOM;
      ctx.beginPath();
      ctx.moveTo(a.x - 4, a.y);
      ctx.lineTo(a.x + 4, a.y);
      ctx.moveTo(a.x, a.y - 4);
      ctx.lineTo(a.x, a.y + 4);
      ctx.stroke();
    }
    ctx.restore();
  });
  return html`<canvas class="checker studio-stage" ref=${ref}></canvas>`;
}

/** The selected part: z per direction, offset, and its slot's rules */
function PartPanel({ kit, name, onSaved }) {
  const part = kit.parts[name];
  const [z, setZ] = useState({});
  const [offset, setOffset] = useState(part?.offset ?? { x: 0, y: 0 });
  const [error, setError] = useState();
  const [busy, setBusy] = useState(false);
  useEffect(() => (setZ({}), setOffset(part?.offset ?? { x: 0, y: 0 })), [name]);
  if (!part) return html`<p class="muted">Click a part to see its z, offset and rules.</p>`;
  const slot = kit.slots[part.slot];
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const zPatch = Object.fromEntries(Object.entries(z).filter(([, v]) => v !== '' && v !== undefined).map(([d, v]) => [d, Number(v)]));
      await api(`kits/${encodeURIComponent(kit.id)}`, {
        method: 'PATCH',
        body: { patch: { parts: { [name]: { ...(Object.keys(zPatch).length ? { z: zPatch } : {}), offset: offset.x || offset.y ? offset : null } } } },
      });
      setZ({});
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return html`<div class="stack">
    <h2 style="margin:0">${name}</h2>
    <dl class="kv">
      <dt>slot</dt><dd>${part.slot}${slot.joint ? ` (follows ${slot.joint})` : ''}</dd>
      <dt>painted in</dt><dd>${part.asset} / ${part.animation}</dd>
      ${slot.clips?.length > 0 && html`<dt>clips</dt><dd>${slot.clips.join(', ')}</dd>`}
      ${slot.tint && html`<dt>tint layers</dt><dd>${[slot.tint].flat().join(', ')}</dd>`}
      ${kit.rules.underHat?.[name] && html`<dt>under a hat</dt><dd>${kit.rules.underHat[name]}</dd>`}
    </dl>
    <strong>z per direction</strong>
    <div class="z-grid">
      ${Object.keys(part.images).map(
        d => html`<label class="row">${d}<input type="number" step="1" value=${z[d] ?? part.z[d]} onInput=${e => setZ(x => ({ ...x, [d]: e.target.value }))} /></label>`
      )}
    </div>
    <p class="muted" style="margin:0">The body (with its head) is 0: below zero is drawn behind it.</p>
    <strong>Offset (head px)</strong>
    <div class="row">
      <label class="row">x <input type="number" value=${offset.x} onInput=${e => setOffset(o => ({ ...o, x: Number(e.target.value) }))} /></label>
      <label class="row">y <input type="number" value=${offset.y} onInput=${e => setOffset(o => ({ ...o, y: Number(e.target.value) }))} /></label>
    </div>
    <button class="primary" disabled=${busy} onClick=${save}>Save</button>
    ${error && html`<p class="error-box">${error}</p>`}
  </div>`;
}

/** What the sweep found for a part in a direction */
function flagsOf(sweep, name, direction, mirror) {
  if (!sweep) return [];
  const source = mirror[direction] ?? direction;
  return sweep.issues.filter(i => i.parts.includes(name) && (i.where.split('/').includes(direction) || i.where.split('/').includes(source) || i.kind === 'z'));
}

export function KitStudio({ kitId }) {
  const data = useApi(`kits/${encodeURIComponent(kitId)}`);
  const recipes = useRecipes(kitId);
  const kit = data.data;
  const [villager, setVillager] = useState();
  const [animation, setAnimation] = useState();
  const [direction, setDirection] = useState('s');
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [onion, setOnion] = useState(false);
  const [showAnchor, setShowAnchor] = useState(false);
  const [selected, setSelected] = useState();
  const [busy, setBusy] = useState();
  const [message, setMessage] = useState();
  const [error, setError] = useState();
  const [fixed, setFixed] = useState({});

  useEffect(() => {
    if (kit && !villager) setVillager({ body: kit.bodies[0]?.id, parts: [] });
  }, [kit]);
  const body = kit && villager ? kit.bodies.find(b => b.id === villager.body) ?? kit.bodies[0] : undefined;
  const animations = body ? Object.keys(body.animations) : [];
  const anim = animation && animations.includes(animation) ? animation : animations.includes('walk') ? 'walk' : animations[0];
  const dirData = body?.animations[anim]?.directions[direction];
  const count = dirData?.frames.length ?? 0;
  useEffect(() => {
    if (!playing || count < 2) return;
    const t = setInterval(() => setFrame(f => (f + 1) % count), 1000 / (body?.animations[anim]?.fps ?? 10));
    return () => clearInterval(t);
  }, [playing, count, anim, body?.id]);
  useEffect(() => setFrame(f => (count ? f % count : 0)), [count]);

  const urls = useMemo(() => {
    if (!kit || !body || !dirData) return [];
    return [...dirData.frames, ...Object.values(kit.parts).map(p => p.images[direction]).filter(Boolean)];
  }, [kit, body?.id, anim, direction]);
  const images = useImages(urls);

  if (data.error) return html`<p class="error-box">${data.error}</p>`;
  if (!kit || !villager) return html`<p class="muted">Loading…</p>`;

  const act = async (label, fn) => {
    setBusy(label);
    setError(undefined);
    setMessage(undefined);
    try {
      setMessage(await fn());
      await data.reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(undefined);
    }
  };
  const sweep = () =>
    act('sweep', async () => {
      const r = await api(`kits/${encodeURIComponent(kitId)}/sweep`, { method: 'POST', body: { count: 30 } });
      return `Swept ${r.result.count} villagers over ${r.result.frames} frames: ${r.result.failed} with a problem.`;
    });
  const track = () =>
    act('track', async () => {
      const r = await api(`kits/${encodeURIComponent(kitId)}/track`, { method: 'POST', body: {} });
      return r.notes.join(' ');
    });
  const fix = async issue => {
    try {
      const t = await api(`kits/${encodeURIComponent(kitId)}/fix`, { method: 'POST', body: issue });
      setFixed(f => ({ ...f, [`${issue.kind}${issue.where}${issue.parts.join()}`]: t.id }));
    } catch (e) {
      setError(e.message);
    }
  };
  const toggle = p =>
    setVillager(v => {
      const slot = kit.parts[p].slot;
      const has = v.parts.includes(p);
      return { ...v, parts: has ? v.parts.filter(q => q !== p) : [...v.parts.filter(q => kit.parts[q].slot !== slot), p] };
    });
  const slots = Object.keys(kit.slots);
  const thumbDir = kit.directions.includes('s') ? 's' : kit.directions[0];
  const addPart = recipes.map.get('kit-add-part');
  const addAnimation = recipes.map.get('add-animation');
  const issues = kit.sweep?.issues ?? [];

  return html`
    <div class="row" style="justify-content:space-between;margin-bottom:12px">
      <div class="row">
        <a class="back" href="#/studio" title="Back to the studios" aria-label="Back to the studios">‹</a>
        <h1 style="margin:0">Character Studio: ${kit.id}</h1>
        <span class="pill stage">${kit.stage}</span>
      </div>
      <div class="row">
        ${addPart && html`<${RecipeButton} recipe=${addPart} args=${{ assetId: kit.id }} label="Add part" onDone=${data.reload} />`}
        ${addAnimation && kit.bodies.length > 0 && html`<${RecipeButton} recipe=${addAnimation} args=${{ assetId: kit.bodies[0].id }} label=${`Add animation (${kit.bodies[0].id})`} />`}
        <button disabled=${!!busy} title="Track every body's head anchors again and re-lock the heads: after a body's frames change" onClick=${track}>${busy === 'track' ? 'Tracking…' : 'Track anchors'}</button>
        <button class="primary" disabled=${!!busy} title="30 random villagers in every frame, checked for scalp showing, parts outside their slots, z conflicts and jumps" onClick=${sweep}>${busy === 'sweep' ? 'Sweeping…' : 'Sweep'}</button>
        <a href=${`#/asset/${encodeURIComponent(kit.id)}`}>Asset page</a>
      </div>
    </div>
    ${message && html`<p class="notice">${message}</p>`}
    ${error && html`<p class="error-box">${error}</p>`}
    ${kit.gaps.length > 0 &&
    html`<p class="notice">${kit.gaps.length} body animation/direction(s) have no anchors for every frame (${kit.gaps.slice(0, 4).map(g => `${g.body} ${g.animation}/${g.direction}`).join(', ')}): Track anchors, so their heads lock.</p>`}
    <div class="studio">
      <div class="card stack studio-left">
        <h2 style="margin:0">Bodies</h2>
        ${kit.bodies.map(
          b => html`<button class=${`studio-item ${villager.body === b.id ? 'on' : ''}`} onClick=${() => setVillager(v => ({ ...v, body: b.id }))}>
            <span class="checker studio-thumb">${b.thumbnail && html`<img src=${b.thumbnail} alt="" />`}</span>
            <span>${b.id}${b.locked ? '' : html` <span class="muted">(own head)</span>`}</span>
          </button>`
        )}
        ${slots.map(
          slot => html`<div class="stack" key=${slot}>
            <h2 style="margin:6px 0 0">${slot} <span class="muted">${kit.slots[slot].joint ? `follows ${kit.slots[slot].joint}` : ''}</span></h2>
            ${Object.entries(kit.parts)
              .filter(([, p]) => p.slot === slot)
              .map(
                ([name, p]) => html`<div class=${`studio-item ${selected === name ? 'sel' : ''}`} key=${name}>
                  <input type="checkbox" checked=${villager.parts.includes(name)} title="On the villager" onChange=${() => toggle(name)} />
                  <button class="link" onClick=${() => setSelected(name)}>
                    <span class="checker studio-thumb">${p.images[thumbDir] && html`<img src=${p.images[thumbDir]} alt="" />`}</span>
                    ${name}
                  </button>
                </div>`
              )}
          </div>`
        )}
      </div>
      <div class="card stack studio-centre">
        <div class="row">
          <select aria-label="Animation" value=${anim} onChange=${e => setAnimation(e.target.value)}>${animations.map(a => html`<option value=${a}>${a}</option>`)}</select>
          <select aria-label="Direction" value=${direction} onChange=${e => setDirection(e.target.value)}>${(body?.directions ?? []).map(d => html`<option value=${d}>${d}</option>`)}</select>
          <button onClick=${() => setPlaying(p => !p)}>${playing ? 'Pause' : 'Play'}</button>
          <button title="A random villager by the kit's chances and rules" onClick=${() => setVillager(roll(kit))}>Roll</button>
          <label class="row" style="gap:4px"><input type="checkbox" checked=${onion} onChange=${e => setOnion(e.target.checked)} /> onion skin</label>
          <label class="row" style="gap:4px"><input type="checkbox" checked=${showAnchor} onChange=${e => setShowAnchor(e.target.checked)} /> anchor</label>
        </div>
        <${Stage} kit=${kit} villager=${villager} animation=${anim} direction=${direction} frame=${frame} onion=${onion} images=${images} showAnchor=${showAnchor} />
        <div class="row">
          <input type="range" min="0" max=${Math.max(0, count - 1)} value=${frame} onInput=${e => (setPlaying(false), setFrame(Number(e.target.value)))} />
          <span class="muted">frame ${frame + 1} of ${count}${dirData?.anchors?.[frame] ? ` · head ×${dirData.anchors[frame].scale} at ${Math.round(dirData.anchors[frame].x)}, ${Math.round(dirData.anchors[frame].y)}${dirData.anchors[frame].rotation ? `, ${dirData.anchors[frame].rotation}°` : ''}` : ' · no anchor'}</span>
        </div>
        <div class="muted">${villager.body}: ${withUnderHat(kit, villager.parts).join(', ') || 'no parts'}</div>
      </div>
      <div class="card studio-right">
        <${PartPanel} kit=${kit} name=${selected} onSaved=${data.reload} />
      </div>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="row" style="justify-content:space-between">
        <h2 style="margin:0">Every part in every direction</h2>
        <span class="muted">${kit.sweep ? `Last sweep ${fmtTime(kit.sweep.at)}: ${kit.sweep.count} villagers, ${kit.sweep.frames} frames, ${issues.length} issue(s)` : 'No sweep yet'}</span>
      </div>
      <div class="studio-matrix">
        <table>
          <tr><th></th>${kit.directions.map(d => html`<th>${d}</th>`)}</tr>
          ${Object.entries(kit.parts).map(
            ([name, p]) => html`<tr key=${name}>
              <th><button class="link" onClick=${() => setSelected(name)}>${name}</button></th>
              ${kit.directions.map(d => {
                const flags = flagsOf(kit.sweep, name, d, kit.mirror);
                return html`<td class=${flags.length ? 'flagged' : ''} title=${flags.map(f => f.message).slice(0, 3).join('\n')}>
                  ${p.images[d] ? html`<img class="checker" src=${p.images[d]} alt="" />` : html`<span class="muted">—</span>`}
                  ${flags.length > 0 && html`<span class="flag">${flags.length}</span>`}
                </td>`;
              })}
            </tr>`
          )}
        </table>
      </div>
      ${issues.length > 0 &&
      html`<ul class="issues">
        ${issues.slice(0, 60).map(i => {
          const key = `${i.kind}${i.where}${i.parts.join()}`;
          return html`<li class="warn" key=${key}>
            [${i.kind}] ${i.where}: ${i.message}
            ${fixed[key] ? html` <a href=${`#/task/${fixed[key]}`}>queued</a>` : html` <button class="link" title="Queue a task for Claude about it" onClick=${() => fix(i)}>Fix this</button>`}
          </li>`;
        })}
        ${issues.length > 60 && html`<li class="muted">… and ${issues.length - 60} more</li>`}
      </ul>`}
    </div>
  `;
}
