import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { html, api, useApi, fmtTime } from './core.js';
import { MARK_TOOLS, NOTE_TOOLS, LAYER_TOOLS, emptyMarkup, nextMarkId, drawMark, simplifyPoints } from './markup.js';
import { MASK_COLOUR, makeLayer, strokeLayer, fillMask, layerEmpty, maskDataUrl, loadMaskLayer, loadPaintLayer } from './mask-painter.js';
import { near } from './pose-editor.js';
import { AssetTabNav, AssetTabs } from './asset-tabs.js';
import { STATUS_LABEL } from './tasks.js';
import { loadImages, isTyping, usePanZoom, beginViewerDraw, drawChecker, ZoomControls } from './viewer.js';
import { setPageContext } from './assistant.js';

export function AssetEditor({ assetId, review, onReviewed, target, initial, tab }) {
  const data = useApi(`assets/${assetId}`);
  const [stage, setStage] = useState();
  const [anim, setAnim] = useState();
  const [dir, setDir] = useState();
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [onion, setOnion] = useState(false);
  const [viewTool, setViewTool] = useState(target?.request?.kind === 'annotate' ? 'pin' : target?.request ? 'pan' : 'place');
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
  // markup
  // Claude's marks, or a request already answered: shown, not edited
  const lookOnly = target?.request?.kind === 'look' || (!!target?.request && target.request.status !== 'pending');
  const notesOnly = target?.request?.kind === 'annotate';
  const [markup, setMarkup] = useState(emptyMarkup);
  // what the assistant's panel says the user is looking at (Phase 15)
  useEffect(() => {
    setPageContext({ frame: anim ? { stage, animation: anim, direction: dir, index: frame + 1 } : undefined, marks: markup.annotations });
  }, [stage, anim, dir, frame, markup.annotations]);
  useEffect(() => () => setPageContext({ frame: undefined, marks: undefined }), []);
  const [brush, setBrush] = useState();
  const [paintColour, setPaintColour] = useState('#ffffff');
  const [maskOpacity, setMaskOpacity] = useState(0.5);
  const [paintOpacity, setPaintOpacity] = useState(1);
  const [arrow, setArrow] = useState(true);
  const [erase, setErase] = useState(false);
  const [altHeld, setAltHeld] = useState(false);
  const [focusMark, setFocusMark] = useState();
  const [hint, setHint] = useState();
  const gestureRef = useRef();
  const pendingFrame = useRef(initial?.frame ? initial.frame - 1 : undefined);
  const markupLoaded = useRef(false);
  const addedRef = useRef();
  const style = useApi(target?.request ? null : 'style');
  const [scopeEdit, setScopeEdit] = useState();
  const [draftTask, setDraftTask] = useState({ kind: 'edit', title: '', instructions: '' });
  const [cut, setCut] = useState({ id: '', description: '' });
  const library = useApi(target?.request ? null : 'assets');
  const [markNote, setMarkNote] = useState('');
  const [saving, setSaving] = useState(false);

  // a new mark's note field takes the focus, ready to type (Enter or Esc hands the keys back to the tools).
  // After the click: its mousedown would otherwise move the focus away again.
  useLayoutEffect(() => {
    const id = addedRef.current;
    if (id === undefined) return;
    addedRef.current = undefined;
    setTimeout(() => document.querySelector(`[data-mark="${id}"]`)?.focus(), 0);
  });

  const d = data.data;
  const asset = d?.asset;

  // a task's (or a request's) markup, once the asset is loaded
  useEffect(() => {
    if (markupLoaded.current || !d) return;
    const t = target?.task?.task;
    const r = target?.request;
    if (target && !t && !r) return; // still loading
    markupLoaded.current = true;
    if (r) {
      const marks = r.kind === 'look' ? r.payload.annotations : (r.result?.annotations ?? []);
      return setMarkup({ ...emptyMarkup(), stage: r.payload.stage, annotations: marks ?? [] });
    }
    if (!t) return;
    setMarkup({ ...emptyMarkup(), stage: t.scope?.stage ?? 'frames', annotations: t.annotations ?? [] });
    const files = target.task.files;
    (async () => {
      for (const [kind, url, at] of [
        ['mask', files.mask, t.attachments.maskAt],
        ['paint', files.paintover, t.attachments.paintoverAt],
      ]) {
        if (!url || !at) continue;
        const [a, dd, n] = at.split('/');
        const src = d.raw?.[a]?.[dd]?.[Number(n) - 1];
        const [img] = src ? await loadImages([src]) : [];
        if (!img) continue;
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        const canvas = kind === 'mask' ? await loadMaskLayer(url, w, h) : await loadPaintLayer(url, w, h);
        setMarkup(m => ({ ...m, [kind]: { at, canvas } }));
      }
    })();
  }, [d, target?.task?.task?.id, target?.request?.id]);


  // initialise selections and the editable draft when the asset loads
  useEffect(() => {
    if (!d) return;
    const first = !stage && initial;
    const st = stage ?? (first?.stage && Object.keys(d[first.stage] ?? {}).length ? first.stage : Object.keys(d.frames).length ? 'frames' : 'raw');
    const set = d[st];
    const want = anim ?? (first ? first.anim : undefined);
    const wantDir = dir ?? (first ? first.dir : undefined);
    const a = want && set[want] ? want : asset.defaultAnimation && set[asset.defaultAnimation] ? asset.defaultAnimation : Object.keys(set)[0];
    const dirs = a ? set[a] : {};
    const dd = wantDir && dirs[wantDir] ? wantDir : asset.defaultDirection && dirs[asset.defaultDirection] ? asset.defaultDirection : asset.directions.find(x => dirs[x]);
    if (first?.frame) setPlaying(false);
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
    loadImages(urls).then(imgs => {
      if (!live) return;
      setImages(imgs);
      // a frame asked for (a mark to show) waits for its animation's frames to arrive
      const f = imgs.length ? pendingFrame.current : undefined;
      if (imgs.length) pendingFrame.current = undefined;
      setFrame(f !== undefined && f < imgs.length ? f : 0);
    });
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

  // keys: V/H/Z and the markup tools (P/R/D/M/B/I) pick tools, E toggles erasing, Esc leaves a candidate
  // (Space and Alt/Shift are usePanZoom's; Alt also erases while held)
  const pickToolRef = useRef();
  useEffect(() => {
    const down = e => {
      if (e.key === 'Alt') setAltHeld(true);
      if (isTyping(e.target) || e.ctrlKey || e.metaKey || e.code === 'Space') return;
      if (e.key === 'Escape') setCandidate(undefined);
      else if (!e.altKey && !e.repeat) {
        const key = e.key.toLowerCase();
        if (key === 'e') return setErase(x => !x);
        const t = { v: 'place', h: 'pan', z: 'zoom' }[key] ?? MARK_TOOLS.find(m => m[3] === key)?.[0];
        if (t === 'place' && target?.request) return;
        if (t) pickToolRef.current?.(t);
      }
    };
    const up = e => e.key === 'Alt' && setAltHeld(false);
    const blur = () => setAltHeld(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => (window.removeEventListener('keydown', down), window.removeEventListener('keyup', up), window.removeEventListener('blur', blur));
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
      // while painting, both neighbours show, so the change can be matched to the frames around it
      const around = LAYER_TOOLS.includes(viewTool) ? [-1, 1] : [-1];
      for (const step of around) {
        const near = images[(frame + step + images.length) % images.length];
        if (!near) continue;
        ctx.globalAlpha = 0.3;
        ctx.drawImage(near, left, top, cw, ch);
        ctx.globalAlpha = 1;
      }
    }
    ctx.drawImage(shown, left, top, cw, ch);
    if (!candidate) {
      const key = `${anim}/${dir}/${frame + 1}`;
      if (stage === 'raw') {
        for (const [layer, alpha] of [[markup.mask, maskOpacity], [markup.paint, paintOpacity]]) {
          if (!layer || layer.at !== key) continue;
          ctx.globalAlpha = alpha;
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(layer.canvas, left, top, cw, ch);
          ctx.globalAlpha = 1;
        }
      }
      if (!markup.stage || markup.stage === stage) {
        for (const a of markup.annotations) if (a.at === key) drawMark(ctx, a, left, top, k, { faded: focusMark !== undefined && focusMark !== a.id });
        const g = gestureRef.current;
        if (g?.mark) drawMark(ctx, g.mark, left, top, k);
      }
    }
    if (editable) {
      ctx.fillStyle = 'rgba(229,72,77,0.85)';
      ctx.fillRect(left, top + (draft.baselineY + 1) * k, cw, 1);
      const px = left + (draft.pivot.x + 0.5) * k;
      const py = top + (draft.pivot.y + 0.5) * k;
      ctx.fillStyle = 'rgba(0,144,255,0.95)';
      ctx.fillRect(px - 6, py, 13, 1.5);
      ctx.fillRect(px, py - 6, 1.5, 13);
      ctx.font = '11px system-ui';
      // per-frame attachment points (attachment_keyframes): where the point is held on this frame
      const source = asset.animations[asset.animations[anim]?.derived?.from ?? anim];
      const keyed = name => {
        let list = source?.attachments?.[dir]?.[name];
        const flip = !list && !!asset.mirror[dir];
        if (flip) list = source?.attachments?.[asset.mirror[dir]]?.[name];
        if (!list?.length) return undefined;
        const kf = [...list].reverse().find(f => f.frame <= frame) ?? list[0];
        return { x: flip ? 2 * asset.pivot.x - kf.x : kf.x, y: kf.y };
      };
      for (const [name, fixed] of Object.entries(draft.attachmentPoints)) {
        const held = keyed(name);
        const p = held ?? fixed;
        const ax = left + (p.x + 0.5) * k;
        const ay = top + (p.y + 0.5) * k;
        ctx.fillStyle = held ? 'rgba(200,60,220,0.95)' : 'rgba(47,170,90,0.95)';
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


  // --- markup -----------------------------------------------------------------
  const markKey = `${anim}/${dir}/${frame + 1}`;
  const brushSize = brush ?? Math.max(1, Math.round(Math.max(W, H) / 24));
  const isMarkTool = t => MARK_TOOLS.some(m => m[0] === t);
  const toSrc = (mx, my) => {
    const el = scrollRef.current;
    return { x: (mx + el.scrollLeft - x0) / k, y: (my + el.scrollTop - y0) / k };
  };
  const eventPoint = e => {
    const r = scrollRef.current.getBoundingClientRect();
    return toSrc(e.clientX - r.left, e.clientY - r.top);
  };
  const half = v => Math.round(v * 2) / 2;

  const pickTool = t => {
    if (lookOnly && isMarkTool(t)) return;
    if (notesOnly && LAYER_TOOLS.concat('pick').includes(t)) return;
    setHint(undefined);
    setViewTool(t);
    if (isMarkTool(t)) setPlaying(false);
    if (LAYER_TOOLS.includes(t) && stage !== 'raw' && Object.keys(d.raw).length) {
      setCandidate(undefined);
      pendingFrame.current = frame; // the same frame, raw
      setStage('raw');
      setHint('Masks and paint-overs go on raw frames: those are what edit_image changes.');
    }
  };
  pickToolRef.current = pickTool;

  const goTo = (at, st) => {
    const [a, dd, n] = at.split('/');
    const next = st ?? markup.stage ?? stage;
    setCandidate(undefined);
    setPlaying(false);
    if (next === stage && a === anim && dd === dir) setFrame(Number(n) - 1);
    else {
      pendingFrame.current = Number(n) - 1;
      if (next !== stage) setStage(next);
      setAnim(a);
      setDir(dd);
    }
  };

  const addMark = m => {
    const id = nextMarkId(markup.annotations);
    addedRef.current = id;
    setFocusMark(id);
    setMarkup(prev => ({ ...prev, stage: prev.stage ?? stage, annotations: [...prev.annotations, { ...m, id, at: markKey, note: '' }], changed: { ...prev.changed, annotations: true } }));
  };
  const setNote = (id, note) => setMarkup(prev => ({ ...prev, annotations: prev.annotations.map(a => (a.id === id ? { ...a, note } : a)), changed: { ...prev.changed, annotations: true } }));
  const removeMark = id =>
    setMarkup(prev => {
      const annotations = prev.annotations.filter(a => a.id !== id);
      return { ...prev, annotations, stage: annotations.length ? prev.stage : undefined, changed: { ...prev.changed, annotations: true } };
    });

  /** The mask or paint layer for the frame on screen, made (or moved here) if need be */
  const layerFor = kind => {
    if (stage !== 'raw' || !shown || candidate) {
      setHint('Masks and paint-overs go on raw frames: switch to raw.');
      return undefined;
    }
    let layer = markup[kind];
    if (layer && layer.at === markKey) return layer;
    const what = kind === 'mask' ? 'mask' : 'paint-over';
    if (layer && !layerEmpty(layer.canvas) && !confirm(`Your ${what} is on ${layer.at}. Move it to this frame? The one on ${layer.at} is cleared.`)) return undefined;
    layer = { at: markKey, canvas: makeLayer(shown.naturalWidth, shown.naturalHeight) };
    setMarkup(m => ({ ...m, [kind]: layer, changed: { ...m.changed, [kind]: true } }));
    return layer;
  };
  const touched = kind => setMarkup(m => (m.changed[kind] ? m : { ...m, changed: { ...m.changed, [kind]: true } }));
  const clearLayer = kind => setMarkup(m => ({ ...m, [kind]: null, changed: { ...m.changed, [kind]: true } }));

  const pickColour = p => {
    const c = makeLayer(1, 1).getContext('2d', { willReadFrequently: true });
    const at = [Math.floor(p.x), Math.floor(p.y)];
    let px;
    const paint = markup.paint?.at === markKey ? markup.paint.canvas : undefined;
    if (paint) px = paint.getContext('2d').getImageData(at[0], at[1], 1, 1).data;
    if (!px || px[3] < 8) {
      c.drawImage(shown, -at[0], -at[1]);
      px = c.getImageData(0, 0, 1, 1).data;
    }
    if (px[3] < 8) return setHint('That pixel is transparent: nothing to pick.');
    setPaintColour(`#${[px[0], px[1], px[2]].map(v => v.toString(16).padStart(2, '0')).join('')}`);
    setViewTool('paint');
  };

  const startMark = (e, mx, my) => {
    if (candidate || !shown || lookOnly) return;
    const p = toSrc(mx, my);
    const inside = p.x >= 0 && p.y >= 0 && p.x < shown.naturalWidth && p.y < shown.naturalHeight;
    if (NOTE_TOOLS.includes(viewTool)) {
      if (!inside) return;
      if (markup.stage && markup.stage !== stage && markup.annotations.length) {
        return setHint(`Your marks are on the ${markup.stage === 'raw' ? 'raw' : 'normalised'} frames: switch back to add more.`);
      }
      if (viewTool === 'pin') return addMark({ type: 'pin', x: Math.floor(p.x), y: Math.floor(p.y) });
      gestureRef.current = { tool: viewTool, start: p, points: [[half(p.x), half(p.y)]] };
    } else if (LAYER_TOOLS.includes(viewTool)) {
      const layer = layerFor(viewTool);
      if (!layer) return;
      touched(viewTool);
      const opts = { erase: erase || e.altKey, hard: !!d.pixel && viewTool === 'paint' };
      const colour = viewTool === 'mask' ? MASK_COLOUR : paintColour;
      strokeLayer(layer.canvas, p, p, brushSize, colour, opts);
      gestureRef.current = { tool: viewTool, layer, last: p, opts, colour };
    } else if (viewTool === 'pick') {
      if (inside) pickColour(p);
      return;
    } else return;
    scrollRef.current.setPointerCapture(e.pointerId);
    drawRef.current();
  };
  const moveMark = e => {
    const g = gestureRef.current;
    if (!g) return;
    const p = eventPoint(e);
    if (g.layer) {
      strokeLayer(g.layer.canvas, g.last, p, brushSize, g.colour, g.opts);
      g.last = p;
    } else if (g.tool === 'box') {
      const x = Math.floor(Math.min(g.start.x, p.x));
      const y = Math.floor(Math.min(g.start.y, p.y));
      g.mark = { type: 'box', rect: { x, y, width: Math.max(1, Math.ceil(Math.max(g.start.x, p.x)) - x), height: Math.max(1, Math.ceil(Math.max(g.start.y, p.y)) - y) } };
    } else if (g.tool === 'stroke') {
      g.points.push([half(p.x), half(p.y)]);
      g.mark = { type: 'stroke', points: g.points, arrow };
    }
    drawRef.current();
  };
  const endMark = () => {
    const g = gestureRef.current;
    gestureRef.current = undefined;
    if (!g) return;
    if (g.tool === 'box' && g.mark && g.mark.rect.width * g.mark.rect.height >= 2) addMark({ type: 'box', rect: g.mark.rect });
    if (g.tool === 'stroke') {
      const points = simplifyPoints(g.points);
      if (points.length >= 2) addMark({ type: 'stroke', points, arrow });
    }
    drawRef.current();
  };

  /** The mask and paint-over as the markup route takes them: only what changed; null removes */
  const layersBody = () => {
    const out = {};
    for (const [kind, field] of [
      ['mask', 'mask'],
      ['paint', 'paintover'],
    ]) {
      if (!markup.changed[kind]) continue;
      const layer = markup[kind];
      if (!layer || layerEmpty(layer.canvas)) out[field] = null;
      else {
        out[field] = kind === 'mask' ? maskDataUrl(layer.canvas) : layer.canvas.toDataURL('image/png');
        out[`${field}At`] = layer.at;
      }
    }
    return out;
  };
  const hasMarkup = markup.annotations.length > 0 || !!markup.mask || !!markup.paint;
  const markedKeys = [...markup.annotations.map(a => a.at), markup.mask?.at, markup.paint?.at].filter(Boolean);
  const scopeDefault = () => {
    const parts = markedKeys.map(k => k.split('/'));
    const animation = parts[0]?.[0] ?? anim ?? '';
    const same = parts.filter(p => p[0] === animation);
    const dirsMarked = [...new Set(same.map(p => p[1]))];
    const nums = same.map(p => Number(p[2]));
    return { animation, directions: dirsMarked.length ? dirsMarked : dir ? [dir] : [], from: nums.length ? String(Math.min(...nums)) : '', to: nums.length ? String(Math.max(...nums)) : '' };
  };
  const scopeNow = scopeEdit ?? scopeDefault();
  const setScopeField = (key, value) => setScopeEdit({ ...scopeNow, [key]: value });

  const saveMarkup = async status => {
    setSaving(true);
    setError(undefined);
    setMessage(undefined);
    try {
      const t = target?.task?.task;
      if (t) {
        let rev = t.rev;
        if (t.status === 'review') {
          if (!markNote.trim()) throw new Error('Say what still needs changing: the note goes with the markup.');
          rev = (await api(`tasks/${t.id}/reopen`, { method: 'POST', body: { rev, text: markNote } })).rev;
        }
        await api(`tasks/${t.id}/markup`, { method: 'POST', body: { ...(markup.changed.annotations ? { annotations: markup.annotations } : {}), ...layersBody(), rev } });
        location.hash = `#/task/${t.id}`;
        return;
      }
      const r = target?.request;
      if (r) {
        await api(`requests/${r.id}`, { method: 'POST', body: r.kind === 'look' ? { note: markNote || undefined } : { annotations: markup.annotations, note: markNote || undefined } });
        onReviewed?.();
        setMessage(r.kind === 'look' ? 'Closed. Claude gets your note, if any.' : 'Sent to Claude. It picks your marks up with job_wait.');
        return;
      }
      const sc = scopeNow;
      const stageOf = markup.stage ?? (Object.keys(d.frames).length ? 'frames' : 'raw');
      const created = await api('tasks', {
        method: 'POST',
        body: {
          kind: taskKind,
          title: draftTask.title.trim() || (markup.annotations[0]?.note ? `${asset.id}: ${markup.annotations[0].note}` : `Changes to ${asset.id}`),
          assetId: asset.id,
          status,
          scope: {
            stage: stageOf,
            ...(sc.animation ? { animation: sc.animation } : {}),
            ...(sc.directions.length ? { directions: sc.directions } : {}),
            ...(sc.from ? { frames: [Number(sc.from), Number(sc.to || sc.from)] } : {}),
          },
          instructions: draftTask.instructions,
          annotations: markup.annotations,
        },
      });
      const layers = layersBody();
      if (Object.keys(layers).length) await api(`tasks/${created.id}/markup`, { method: 'POST', body: { ...layers, rev: created.rev } });
      location.hash = `#/task/${created.id}`;
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  // a reference or a mockup: what the boxes (and the mask) show, cut out into a new reference, free
  const isRef = asset && (asset.kind === 'reference' || asset.kind === 'scene');
  // the Asset page (not a review or a request): the tabs below the viewer (Phase 12)
  const tabbed = !review && !target?.request;
  const boxes = markup.annotations.filter(a => a.type === 'box');
  const cutAt = boxes[0]?.at ?? markup.mask?.at;
  const cutBoxes = markup.stage === 'raw' || !boxes.length ? boxes.filter(b => b.at === cutAt) : [];
  const cutMask = markup.mask && markup.mask.at === cutAt && !layerEmpty(markup.mask.canvas) ? markup.mask : undefined;
  const taskKind = isRef ? (['reference', 'note'].includes(draftTask.kind) ? draftTask.kind : 'reference') : draftTask.kind;
  const cutOut = async () => {
    setSaving(true);
    setError(undefined);
    try {
      const res = await api(`assets/${asset.id}/extract`, {
        method: 'POST',
        body: {
          id: cut.id,
          ...(cut.description.trim() ? { description: cut.description.trim() } : {}),
          at: cutAt,
          regions: cutBoxes.map(b => ({ ...b.rect, ...(b.note ? { label: b.note } : {}) })),
          ...(cutMask ? { mask: maskDataUrl(cutMask.canvas) } : {}),
        },
      });
      location.hash = `#/asset/${res.assetId}`;
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const markupPanel = () => {
    const t = target?.task?.task;
    const r = target?.request;
    const swatches = style.data?.palette?.colours ?? [];
    const layerCard = (kind, label) => {
      const layer = markup[kind];
      return html`<div class="stack layer-box">
        <div class="row">
          <strong>${label}</strong>
          <span class="muted">${layer ? `raw ${layer.at}` : 'not painted'}</span>
          ${layer && layer.at !== markKey && html`<button class="link" onClick=${() => goTo(layer.at, 'raw')}>show</button>`}
          ${layer && html`<button class="link" onClick=${() => clearLayer(kind)}>remove</button>`}
        </div>
        ${kind === 'mask' &&
        html`<div class="row">
          ${[['sprite', 'Whole sprite'], ['invert', 'Invert'], ['all', 'All'], ['clear', 'Clear']].map(
            ([mode, l]) => html`<button disabled=${stage !== 'raw'} onClick=${() => {
              const lay = layerFor('mask');
              if (!lay) return;
              fillMask(lay.canvas, mode, shown);
              touched('mask');
              drawRef.current();
            }}>${l}</button>`
          )}
        </div>`}
        ${kind === 'paint' &&
        html`<div class="row swatches">
          ${swatches.slice(0, 48).map(c => html`<button class=${`swatch${c.toLowerCase() === paintColour.toLowerCase() ? ' on' : ''}`} style=${{ background: c }} title=${c} aria-label=${`Paint ${c}`} onClick=${() => (setPaintColour(c), setViewTool('paint'))}></button>`)}
          <input type="color" value=${paintColour} aria-label="Paint colour" onInput=${e => setPaintColour(e.target.value)} />
          <button class=${viewTool === 'pick' ? 'on' : ''} title="Pick a colour from the frame (I)" onClick=${() => pickTool('pick')}>Pick</button>
        </div>`}
        <label class="row" style="gap:6px">${kind === 'mask' ? 'overlay' : 'opacity'}
          <input type="range" min="0.1" max="1" step="0.05" value=${kind === 'mask' ? maskOpacity : paintOpacity} onInput=${e => (kind === 'mask' ? setMaskOpacity : setPaintOpacity)(Number(e.target.value))} />
        </label>
      </div>`;
    };
    return html`<div class="card stack markup">
      <h2>${r?.kind === 'look' ? 'Claude’s marks' : t ? 'Markup for the task' : r ? (r.status === 'pending' ? 'Point it out' : 'What you pointed at') : 'Markup'}</h2>
      ${t && html`<p class="muted" style="margin:0">For <a href=${`#/task/${t.id}`}>${t.title}</a> (${STATUS_LABEL[t.status]}).</p>`}
      ${!markup.annotations.length && !lookOnly && html`<p class="muted" style="margin:0">Pick Pin, Box or Arrow and mark the frame; each mark gets a number and a note.${notesOnly ? '' : ' Mask and Paint go on raw frames.'}</p>`}
      ${markup.stage && markup.annotations.length > 0 && markup.stage !== stage && html`<p class="muted" style="margin:0">The marks are on the ${markup.stage === 'raw' ? 'raw' : 'normalised'} frames.</p>`}
      ${markup.annotations.length > 0 &&
      html`<ol class="marks">
        ${markup.annotations.map(
          a => html`<li class=${focusMark === a.id ? 'on' : ''}>
            <button class="mark-id" title=${`Show ${a.at}`} onClick=${() => (setFocusMark(a.id), goTo(a.at))}>${a.id}</button>
            <div class="stack" style="gap:2px;flex:1">
              <span class="muted">${a.type} · ${a.at}</span>
              ${lookOnly
                ? html`<span>${a.note}</span>`
                : html`<input type="text" data-mark=${a.id} value=${a.note} placeholder="what about it" onFocus=${() => setFocusMark(a.id)} onKeyDown=${e => (e.key === 'Enter' || e.key === 'Escape') && e.target.blur()} onInput=${e => setNote(a.id, e.target.value)} />`}
            </div>
            ${!lookOnly && html`<button class="icon" title="Remove this mark" aria-label=${`Remove mark ${a.id}`} onClick=${() => removeMark(a.id)}>×</button>`}
          </li>`
        )}
      </ol>`}
      ${!notesOnly && !lookOnly && (markup.mask || viewTool === 'mask') && layerCard('mask', 'Mask: what may change')}
      ${!notesOnly && !lookOnly && (markup.paint || viewTool === 'paint' || viewTool === 'pick') && layerCard('paint', 'Paint-over')}
      ${!t && !r &&
      isRef &&
      hasMarkup &&
      html`<fieldset class="stack">
        <legend>Cut out into a new reference</legend>
        ${cutBoxes.length || cutMask
          ? html`<p class="muted" style="margin:0">Free. ${cutBoxes.length ? `${cutBoxes.length} box${cutBoxes.length > 1 ? 'es' : ''}, each one image named by its note` : 'The masked area'}${cutBoxes.length && cutMask ? ', limited to the mask' : ''}, from raw ${cutAt}.${boxes.length > cutBoxes.length ? ' Boxes on other frames are left out.' : ''} For variations, a turnaround or poses, queue a reference task below instead, or from the new reference.</p>`
          : html`<p class="warn-text" style="margin:0">Draw the boxes on the raw image (or paint a mask) to cut them out.</p>`}
        <div class="row">
          <label class="row" style="gap:6px">id <input type="text" style="width:160px" value=${cut.id} placeholder="trees" onInput=${e => setCut({ ...cut, id: e.target.value.trim().toLowerCase() })} /></label>
        </div>
        <input type="text" value=${cut.description} placeholder="what it shows (Claude draws from this)" onInput=${e => setCut({ ...cut, description: e.target.value })} />
        <div class="row">
          <button disabled=${saving || !(cutBoxes.length || cutMask) || !/^[a-z0-9][a-z0-9-_]*$/.test(cut.id)} onClick=${cutOut}>Cut out</button>
        </div>
      </fieldset>`}
      ${!t && !r &&
      hasMarkup &&
      html`<fieldset class="stack">
        <legend>New task</legend>
        <div class="row">
          <label class="row" style="gap:6px">kind
            <select value=${taskKind} onChange=${e => setDraftTask({ ...draftTask, kind: e.target.value })}>
              ${(isRef ? ['reference', 'note'] : ['edit', 'regenerate', 'animate', 'note']).map(k2 => html`<option value=${k2}>${k2}</option>`)}
            </select>
          </label>
          <label class="row" style="gap:6px">animation <input type="text" style="width:100px" value=${scopeNow.animation} onInput=${e => setScopeField('animation', e.target.value.trim())} /></label>
        </div>
        <div class="row">
          <span class="muted">directions</span>
          ${asset.directions.map(
            x => html`<label class="row" style="gap:3px"><input type="checkbox" checked=${scopeNow.directions.includes(x)} onChange=${() => setScopeField('directions', scopeNow.directions.includes(x) ? scopeNow.directions.filter(y => y !== x) : [...scopeNow.directions, x])} />${x}</label>`
          )}
        </div>
        <label class="row" style="gap:6px">frames
          <input type="number" min="1" style="width:60px" value=${scopeNow.from} placeholder="all" aria-label="First frame" onInput=${e => setScopeField('from', e.target.value)} />–
          <input type="number" min="1" style="width:60px" value=${scopeNow.to} aria-label="Last frame" onInput=${e => setScopeField('to', e.target.value)} />
        </label>
        <input type="text" value=${draftTask.title} placeholder="title (default: the first note)" onInput=${e => setDraftTask({ ...draftTask, title: e.target.value })} />
        <textarea rows="3" value=${draftTask.instructions} placeholder=${isRef ? 'What to make from what you marked: "four variations of each tree", "this character from the front, side and back, and running"' : 'What to change, in words: the marks show where'} onInput=${e => setDraftTask({ ...draftTask, instructions: e.target.value })} />
        <div class="row">
          <button class="primary" disabled=${saving} onClick=${() => saveMarkup('queued')}>Queue it</button>
          <button disabled=${saving} onClick=${() => saveMarkup('draft')}>Save as draft</button>
          <button class="link" disabled=${saving} onClick=${() => (setMarkup(emptyMarkup()), setScopeEdit(undefined))}>Discard</button>
        </div>
      </fieldset>`}
      ${(t || r) &&
      html`<div class="stack">
        ${(t?.status === 'review' || r?.status === 'pending') &&
        html`<textarea rows="2" value=${markNote} onInput=${e => setMarkNote(e.target.value)} placeholder=${t ? 'What still needs changing (goes with the markup)' : lookOnly ? 'A note back to Claude (optional)' : 'A note for Claude (optional)'} />`}
        <div class="row">
          ${t &&
          html`<button class="primary" disabled=${saving} onClick=${() => saveMarkup()}>${t.status === 'review' ? 'Reopen with this markup' : 'Save to the task'}</button>
            <a href=${`#/task/${t.id}`}>Back to the task</a>`}
          ${r &&
          r.status === 'pending' &&
          html`<button class="primary" disabled=${saving} onClick=${() => saveMarkup()}>${lookOnly ? 'Got it' : 'Send to Claude'}</button>
            <button class="danger" disabled=${saving} onClick=${async () => (await api(`requests/${r.id}/cancel`, { method: 'POST', body: {} }), onReviewed?.())}>${lookOnly ? 'Dismiss' : 'Cancel'}</button>`}
        </div>
      </div>`}
    </div>`;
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

  /** candidate sets: viewed in the viewer; on the Asset page they sit in the Directions tab */
  const candidatesCard = () => d.candidates?.length > 0 && html`<div class="card">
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
        </div>`;
  /** the viewer on an animation (and direction), from a tab; it switches stage when only the other has it */
  const show = ({ anim: a, dir: x }) => {
    setCandidate(undefined);
    const st = d[stage]?.[a] ? stage : d.frames[a] ? 'frames' : d.raw[a] ? 'raw' : stage;
    if (st !== stage) setStage(st);
    if (a) setAnim(a);
    if (x) setDir(x);
    viewerRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };

  return html`
    ${!review &&
    html`<div class="row" style="justify-content:space-between;margin-bottom:12px">
      <div class="row">
        <a class="back" href="#/production" title="Back to production" aria-label="Back to production">‹</a>
        <h1 style="margin:0">${asset.id}</h1>
        ${d.stageLabel && html`<span class="pill stage" title=${d.nextStage ? `Next: ${d.nextStage.label}, needs ${d.nextStage.needs}` : 'At its last stage'}>${d.stageLabel}</span>`}
      </div>
      <div class="row">
        <a
          class="button"
          title="Ask Claude for a change to what you're looking at: it waits in the queue"
          href=${`#/task/new?${new URLSearchParams({ asset: asset.id, stage: stage ?? 'frames', ...(isRef ? { kind: 'reference' } : {}), ...(anim ? { anim } : {}), ...(dir ? { dir } : {}), ...(!playing && images.length > 1 ? { frame: String(frame + 1) } : {}) })}`}
        >New task</a>
        ${asset.kind === 'reference' && html`<a class="button" title="A new asset drawn from this reference: the brief, with it picked" href=${`#/new-asset?${new URLSearchParams({ ref: `ref:${asset.id}` })}`}>New asset from this</a>`}
        ${asset.kind === 'character' && html`<a class="button" title="Drag the skeleton's joints, or edit a motion's keyframes" href=${`#/studio/joints/${encodeURIComponent(asset.id)}`}>Edit joints</a>`}
        ${asset.kind === 'kit' && html`<a class="button primary" title="The kit's bodies, slots and parts, a live villager, and the sweep" href=${`#/studio/${encodeURIComponent(asset.id)}`}>Studio</a>`}
        ${!isRef && asset.kind !== 'kit' && html`<a class="button" title="The asset's 3D model: fit, front, every direction, the box editor" href=${`#/studio/model/${encodeURIComponent(asset.id)}`}>Model</a>`}
        ${d.export?.exported && asset.kind !== 'tileset' && html`<a class="button" title="The last export played through content-manager, texture-atlas and sprite, as the game will" href=${`#/ship/${encodeURIComponent(asset.id)}`}>Export preview</a>`}
        <a href=${`#/settings/history/${encodeURIComponent(asset.id)}`}>History</a>
        ${asset.kind !== 'reference' && html`<span class=${`pill ${asset.status}`}>${asset.status}</span>`}
      </div>
    </div>`}
    <p class="muted" style="margin-top:0">${asset.description} · ${asset.canvas.width}×${asset.canvas.height} · ${asset.kind}</p>
    ${d.export?.stale &&
    html`<p class="notice">Changed since it was exported on ${fmtTime(d.export.exportedAt)} (${d.export.changesSince.join('; ')}). Export it again to update the game.</p>`}
    ${asset.reviewNotes && html`<p>Last review: ${asset.reviewNotes}</p>`}
    ${tabbed && html`<${AssetTabNav} asset=${asset} tab=${tab ?? 'overview'} />`}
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
              ].filter(([t]) => t !== 'place' || !target?.request).map(([t, label, title]) => html`<button class=${viewTool === t ? 'on' : ''} title=${title} onClick=${() => setViewTool(t)}>${label}</button>`)}
            </span>
            <${ZoomControls} pz=${pz} pixel=${d.pixel} pctTitle="Zoom, relative to the asset canvas" fitTitle="Fit the frame in the viewer" />
          </div>
          ${!lookOnly &&
          html`<div class="row" style="margin-top:8px">
            <span class="seg" aria-label="Mark up">
              ${MARK_TOOLS.filter(([t]) => !notesOnly || NOTE_TOOLS.includes(t)).map(
                ([t, label, tip]) => html`<button class=${viewTool === t ? 'on' : ''} title=${tip} disabled=${!!candidate} onClick=${() => pickTool(t)}>${label}</button>`
              )}
            </span>
            ${viewTool === 'stroke' && html`<label class="row" style="gap:4px"><input type="checkbox" checked=${arrow} onChange=${e => setArrow(e.target.checked)} /> arrowhead</label>`}
            ${LAYER_TOOLS.includes(viewTool) &&
            html`<label class="row" style="gap:4px">brush
                <input type="range" min="1" max=${Math.max(8, Math.round(Math.max(W, H) / 3))} value=${brushSize} onInput=${e => setBrush(Number(e.target.value))} />${brushSize}px
              </label>
              <button class=${erase || altHeld ? 'on' : ''} title="Erase (E toggles; or hold Alt)" onClick=${() => setErase(x => !x)}>Erase</button>`}
          </div>`}
          ${hint && html`<p class="muted" style="margin:6px 0 0">${hint}</p>`}
          ${viewing &&
          html`<div class="row viewing">
            <span>Viewing candidate ${candidate.fi + 1} of ${viewing.files.length} from <span class="mono">${viewing.genId}</span>${candImg ? ` · ${candImg.naturalWidth}×${candImg.naturalHeight}` : ''}</span>
            <button onClick=${() => setCandidate(undefined)}>Back to frames</button>
          </div>`}
          <div class="viewer" ref=${viewerRef}>
            <div
              class="viewer-scroll"
              ref=${scrollRef}
              style=${{ cursor: pz.cursor(viewTool, isMarkTool(viewTool) ? (viewTool === 'pick' ? 'copy' : 'crosshair') : editable ? 'crosshair' : 'default') }}
              onScroll=${() => drawRef.current()}
              onPointerDown=${e => pz.pointerDown(e, viewTool, (mx, my) => (viewTool === 'place' ? place(mx, my) : startMark(e, mx, my)))}
              onPointerMove=${e => (pz.pointerMove(e), moveMark(e))}
              onPointerUp=${() => (pz.endDrag(), endMark())}
              onPointerCancel=${() => (pz.endDrag(), endMark())}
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
        ${!tabbed && candidatesCard()}
      </div>
      <div class="stack">
        ${(target || hasMarkup || isMarkTool(viewTool)) && markupPanel()}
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
        ${!target?.request && asset.kind !== 'reference' && html`<div class="card stack">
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
        </div>`}
        ${spec && !target?.request && asset.kind !== 'reference' &&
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
        ${!target?.request && asset.kind === 'reference' && (message || error) && html`<div class="card stack">
          ${message && html`<div class="muted">${message}</div>`}
          ${error && html`<div class="error-box">${error}</div>`}
        </div>`}
        ${!target?.request && asset.kind !== 'reference' && html`<div class="card stack">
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
            <ul class="issues">
              ${qa.issues.map(
                i => html`<li class=${i.level}>
                  ${i.where}: ${i.message}
                  ${i.level !== 'info' &&
                  html` <button
                    class="link"
                    title="Queue a task for Claude, scoped to these frames, with the issue marked on them"
                    onClick=${() => run('Queued a task to fix it (Work → Queue).', async () => (await api(`assets/${assetId}/qa-task`, { method: 'POST', body: i }), await data.reload()))}
                  >Fix this</button>`}
                </li>`
              )}
            </ul>
            ${!qa.issues.length && html`<p class="muted">No issues.</p>`}
          </div>`}
        </div>`}
        ${target?.request && message && html`<div class="muted">${message}</div>`}
        ${target?.request && error && html`<div class="error-box">${error}</div>`}
      </div>
    </div>
    ${tabbed &&
    html`<${AssetTabs}
      tab=${tab ?? 'overview'}
      d=${d}
      reload=${data.reload}
      library=${library.data}
      candidates=${candidatesCard()}
      show=${show}
      at=${anim && dir ? `${anim}/${dir}/${frame + 1}` : undefined}
    />`}
  `;
}
