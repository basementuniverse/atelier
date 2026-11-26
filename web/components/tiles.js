// Tiles and scenes in the web app (Phase 17): the tile picker (every tile in a grid, its fields
// painted across tiles with a brush), and a scene's objects (the widget's picker) and layout.
import { useEffect, useState } from 'preact/hooks';
import { html, api, useApi } from './core.js';
import { ObjectPicker } from '../ui/objects.js';

const parseValue = v => (v === 'true' ? true : v === 'false' ? false : v !== '' && !Number.isNaN(Number(v)) ? Number(v) : v);

/** Every tile in a grid, with its fields; a brush sets (or clears) one field across the tiles you click or drag over */
export function TilesTab({ d, reload }) {
  const ts = d.asset.tileset;
  const names = Object.keys(ts?.tiles ?? {}).sort();
  const [fields, setFields] = useState(() => Object.fromEntries(names.map(n => [n, { ...(ts.tiles[n].fields ?? {}) }])));
  const known = [...new Set(names.flatMap(n => Object.keys(fields[n] ?? {})))].sort();
  const [field, setField] = useState(known[0] ?? 'solid');
  const [value, setValue] = useState('true');
  const [erase, setErase] = useState(false);
  const [painting, setPainting] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState();
  const [error, setError] = useState();
  useEffect(() => {
    const up = () => setPainting(false);
    addEventListener('pointerup', up);
    return () => removeEventListener('pointerup', up);
  }, []);
  if (!ts || !names.length) return html`<div class="card"><p class="muted">No tiles yet: generate_tileset, generate_tiles_pro, import_tileset or tile_from_model.</p></div>`;
  const paint = n => {
    if (!field.trim()) return;
    setFields(f => {
      const next = { ...f[n] };
      if (erase) delete next[field.trim()];
      else next[field.trim()] = parseValue(value);
      return { ...f, [n]: next };
    });
    setDirty(true);
  };
  const save = async () => {
    setError(undefined);
    try {
      await api(`assets/${encodeURIComponent(d.asset.id)}/tiles`, { method: 'PATCH', body: { tiles: Object.fromEntries(names.map(n => [n, { fields: fields[n] ?? {} }])) } });
      setDirty(false);
      setMessage('Saved: export_asset writes them onto the tile definitions.');
      reload();
    } catch (e) {
      setError(e.message);
    }
  };
  const img = n => d.frames?.[n]?.default?.[0] ?? d.raw?.[n]?.default?.[0];
  const show = f => Object.entries(f ?? {}).map(([k, v]) => `${k}${v === true ? '' : `=${v}`}`).join(' ');
  return html`<div class="card stack">
    <h2 style="margin:0">Tiles <span class="muted">(${names.length}${ts.shape && ts.shape !== 'square' ? `, ${ts.shape}` : ''}${ts.chain ? `, chained onto ${ts.chain.from} by ${ts.chain.terrain}` : ''})</span></h2>
    <p class="muted" style="margin:0">Fields go onto each tile's definition in the export, for the game: tile-map's getLayerRectangles finds the solid ones, say. Pick a field and a value, then click or drag across tiles; Erase takes the field off.</p>
    <div class="row">
      <label class="row">Field <input list="tile-fields" style="width:120px" value=${field} onInput=${e => setField(e.target.value)} /></label>
      <datalist id="tile-fields">${['solid', 'water', 'walkable', 'slow', ...known].filter((x, i, a) => a.indexOf(x) === i).map(f => html`<option value=${f} />`)}</datalist>
      <label class="row">Value <input style="width:90px" value=${value} disabled=${erase} onInput=${e => setValue(e.target.value)} /></label>
      <label class="row"><input type="checkbox" checked=${erase} onChange=${e => setErase(e.target.checked)} /> Erase</label>
      <button class="primary" disabled=${!dirty} onClick=${save}>Save</button>
      ${message && html`<span class="muted">${message}</span>`}
    </div>
    ${error && html`<p class="error-box">${error}</p>`}
    <div class="tile-grid" onPointerLeave=${() => setPainting(false)}>
      ${names.map(n => {
        const t = ts.tiles[n];
        const src = img(n);
        return html`<button
          class="tile-cell"
          title=${[n, t.corners ? `corners ${t.corners.NW} ${t.corners.NE} / ${t.corners.SW} ${t.corners.SE}` : '', t.mask ? `${t.mask.rule} mask ${t.mask.bits.toString(2).padStart(t.mask.arity, '0')}` : '', t.model ? `from ${t.model.asset}'s model at ${t.model.yaw}°` : ''].filter(Boolean).join('\n')}
          onPointerDown=${e => (e.preventDefault(), setPainting(true), paint(n))}
          onPointerEnter=${() => painting && paint(n)}
        >
          <div class=${`img checker${d.pixel ? ' crisp' : ''}`}>${src ? html`<img src=${src} alt="" draggable="false" />` : html`<span class="muted">none</span>`}</div>
          <div class="tile-name">${n}</div>
          <div class="tile-fields">${show(fields[n]) || html`<span class="muted">—</span>`}</div>
        </button>`;
      })}
    </div>
  </div>`;
}

/** A scene mockup's objects: cut them out with the widget's picker, and where the cut ones stand */
export function SceneCard({ d, reload }) {
  const id = encodeURIComponent(d.asset.id);
  const layout = useApi(`assets/${id}/layout`);
  const [dry, setDry] = useState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState();
  const [done, setDone] = useState();
  const look = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setDry(await api(`assets/${id}/objects`, { method: 'POST', body: { dryRun: true } }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const cut = async ({ only, names }) => {
    const r = await api(`assets/${id}/objects`, { method: 'POST', body: { only, ...(names ? { names } : {}) } });
    setDone(r.objects.map(o => o.assetId).filter(Boolean));
    setDry(undefined);
    layout.reload();
    reload();
  };
  const l = layout.data?.layout;
  return html`<div class="card stack">
    <h2 style="margin:0">Objects in this scene</h2>
    <p class="muted" style="margin:0">
      Cut the props out of the mockup (free): from its latest layer set, or the image itself when it has transparency. Each keeps where it stood, so the scene exports as a layout for the game.
      ${layout.data?.opaque ? ' This mockup is opaque: ask Claude to split it into layers (decompose_layers) or to matte it (extract_objects { matte: true }, about $0.02) first.' : ''}
    </p>
    ${!dry && html`<div class="row"><button class="primary" disabled=${busy} onClick=${look}>${busy ? 'Looking…' : 'Find the objects'}</button>${done?.length > 0 && html`<span class="muted">Cut: ${done.map(a => html`<a href=${`#/asset/${a}`}>${a}</a> `)}</span>`}</div>`}
    ${error && html`<p class="error-box">${error}</p>`}
    ${dry &&
    (dry.objects.length
      ? html`<${ObjectPicker} objects=${dry.objects} into="assets" onExtract=${cut} pixel=${d.pixel} />`
      : html`<p class="muted">No objects found${dry.skipped.length ? `: ${dry.skipped.map(s => `${s.label} (${s.reason})`).join('; ')}` : ''}.</p>`)}
    ${l &&
    html`<div class="stack">
      <strong>Layout</strong>
      <span class="muted">${l.width}×${l.height} game px · exported as ${d.asset.id}-layout with the scene, or by scene_layout</span>
      <ul class="layout-list">${l.objects.map(o => html`<li><a href=${`#/asset/${o.id}`}>${o.id}</a> <span class="muted">at (${o.x}, ${o.y}), z ${o.z}</span></li>`)}</ul>
    </div>`}
  </div>`;
}
