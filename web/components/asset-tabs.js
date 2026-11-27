// The Asset page in tabs (Phase 12), below the frame viewer: Overview, Directions, Animations,
// Model and rig, Finishing, Export, History. Each tab carries its recipes as buttons with an estimate.
import { useState } from 'preact/hooks';
import { html, api, fmtTime } from './core.js';
import { ModelCard } from '../pages/model.js';
import { History } from '../pages/history.js';
import { ReferencesCard } from './references-card.js';
import { RecipeBar, RecipeButton, StageStrip, SuggestionList, useRecipes } from './workflow.js';
import { NotesCard } from './notes.js';
import { SceneCard, TilesTab } from './tiles.js';

export const ASSET_TABS = [
  ['overview', 'Overview'],
  ['tiles', 'Tiles'],
  ['directions', 'Directions'],
  ['animations', 'Animations'],
  ['model', 'Model and rig'],
  ['finishing', 'Finishing'],
  ['export', 'Export'],
  ['history', 'History'],
];

const isRefKind = kind => kind === 'reference' || kind === 'scene';

/** The tabs this asset has: references and mockups only have an overview and a history; kits no animations, model or finishing */
export function tabsFor(asset) {
  if (isRefKind(asset.kind)) return ASSET_TABS.filter(([t]) => t === 'overview' || t === 'history');
  // a kit's frames are its parts: the Studio does the rest
  if (asset.kind === 'kit') return ASSET_TABS.filter(([t]) => ['overview', 'directions', 'export', 'history'].includes(t));
  // a tileset's frames are its tiles (Phase 17): the tile picker instead of directions and animations
  if (asset.kind === 'tileset') return ASSET_TABS.filter(([t]) => ['overview', 'tiles', 'finishing', 'export', 'history'].includes(t));
  return ASSET_TABS.filter(([t]) => t !== 'tiles');
}

export function AssetTabNav({ asset, tab }) {
  return html`<nav class="tabs" aria-label="Asset">
    ${tabsFor(asset).map(([id, label]) => html`<a class=${tab === id ? 'active' : ''} href=${`#/asset/${encodeURIComponent(asset.id)}/${id}`}>${label}</a>`)}
  </nav>`;
}

/** The still's animation as the server works it out: stand, the default, else the first drawn */
function stillOf(d) {
  const raw = d.raw ?? {};
  if (raw.stand) return 'stand';
  if (d.asset.defaultAnimation && raw[d.asset.defaultAnimation]) return d.asset.defaultAnimation;
  return Object.keys(raw).sort()[0];
}

function QaSummary({ d, onFixed }) {
  const [queued, setQueued] = useState({});
  const qa = d.qa;
  if (!qa) return html`<p class="muted">No QA yet: Run QA beside the viewer, or the Audit recipe.</p>`;
  const fix = async (i, n) => {
    try {
      const t = await api(`assets/${encodeURIComponent(d.asset.id)}/qa-task`, { method: 'POST', body: i });
      setQueued(q => ({ ...q, [n]: t.id }));
      onFixed?.();
    } catch (e) {
      setQueued(q => ({ ...q, [n]: { error: e.message } }));
    }
  };
  return html`<div>
    <div class="row">
      <span class=${`pill ${qa.status}`}>${qa.status}</span>
      <span class="muted">${fmtTime(qa.at)} · ${qa.counts.error} error(s), ${qa.counts.warn} warning(s)${qa.current ? '' : ' · the frames changed since'}</span>
    </div>
    <ul class="issues">
      ${qa.issues.map(
        (i, n) => html`<li class=${i.level}>
          ${i.where}: ${i.message}
          ${typeof queued[n] === 'string'
            ? html` <a href=${`#/task/${queued[n]}`}>queued</a>`
            : html` <button class="link" title="Queue a task for Claude, scoped to these frames, with the issue marked on them" onClick=${() => fix(i, n)}>Fix this</button>`}
          ${queued[n]?.error && html` <span class="error-box">${queued[n].error}</span>`}
        </li>`
      )}
    </ul>
  </div>`;
}

/** The last art review (qa_review, Phase 15): findings judged by eye, each with Fix this */
function ReviewSummary({ d, onFixed }) {
  const [queued, setQueued] = useState({});
  const r = d.review;
  if (!r) return null;
  const fix = async n => {
    try {
      const t = await api(`assets/${encodeURIComponent(d.asset.id)}/review-task`, { method: 'POST', body: { index: n } });
      setQueued(q => ({ ...q, [n]: t.id }));
      onFixed?.();
    } catch (e) {
      setQueued(q => ({ ...q, [n]: { error: e.message } }));
    }
  };
  const level = { error: 'error', warn: 'warn', note: 'info' };
  return html`<div class="card">
    <h2>Art review</h2>
    <div class="muted">${fmtTime(r.at)} · by ${r.by === 'assistant' ? 'the assistant' : r.by === 'vision' ? 'Claude' : 'you'} · ${r.stage} · ${r.findings.length} finding(s)</div>
    ${r.summary && html`<p>${r.summary}</p>`}
    <ul class="issues">
      ${r.findings.map((f, n) => {
        const task = queued[n] ?? f.task;
        return html`<li class=${level[f.severity]}>
          <strong>${f.mark.id}.</strong> ${f.mark.at}: ${f.mark.note}
          ${typeof task === 'string'
            ? html` <a href=${`#/task/${task}`}>queued</a>`
            : html` <button class="link" title="Queue an edit task for Claude, scoped to this frame, with the mark on it" onClick=${() => fix(n)}>Fix this</button>`}
          ${task?.error && html` <span class="error-box">${task.error}</span>`}
        </li>`;
      })}
    </ul>
  </div>`;
}

function Overview({ d, library, reload, recipes }) {
  return html`
    <div class="card stack">
      <div class="row" style="justify-content:space-between">
        <h2 style="margin:0">${d.stageLabel ?? d.stage}</h2>
        ${d.nextStage && html`<span class="muted">Next: ${d.nextStage.label}, needs ${d.nextStage.needs}</span>`}
      </div>
      <${StageStrip} stages=${d.stages} next=${d.nextStage} />
      <h2>Next steps</h2>
      <${SuggestionList} items=${d.next} recipes=${recipes.map} onDone=${reload} showAsset=${false} empty="Nothing to do: it's at its last stage." />
      <${RecipeBar} assetId=${d.asset.id} onDone=${reload} />
    </div>
    ${!isRefKind(d.asset.kind) && html`<div class="card"><h2>QA</h2><${QaSummary} d=${d} onFixed=${reload} /></div>`}
    ${!isRefKind(d.asset.kind) && html`<${ReviewSummary} d=${d} onFixed=${reload} />`}
    ${!isRefKind(d.asset.kind) && html`<${NotesCard} assetId=${d.asset.id} key=${d.asset.id} />`}
    ${d.asset.kind === 'scene' && html`<${SceneCard} d=${d} reload=${reload} key=${`scene-${d.asset.id}`} />`}
    <${ReferencesCard} d=${d} library=${library} onChange=${reload} />
  `;
}

function Directions({ d, reload, candidates, show }) {
  const a = d.asset;
  const still = stillOf(d);
  return html`
    <div class="card stack">
      <h2>Directions${still ? html` <span class="muted">(${still})</span>` : ''}</h2>
      <div class="thumbs dir-stills">
        ${a.directions.map(dir => {
          const src = a.mirror[dir] ? a.mirror[dir] : dir;
          const url = still && (d.raw[still]?.[src]?.[0] ?? d.frames[still]?.[src]?.[0]);
          return html`<button class="thumb" title=${`Show ${dir} in the viewer`} onClick=${() => show({ anim: still, dir })}>
            <div class=${`img checker${d.pixel ? ' crisp' : ''}${a.mirror[dir] && url ? ' flipped' : ''}`}>${url ? html`<img src=${url} alt="" />` : html`<span class="muted">none</span>`}</div>
            <div class="row" style="justify-content:space-between;margin-top:4px"><strong>${dir}</strong>${a.mirror[dir] ? html`<span class="muted">flip of ${a.mirror[dir]}</span>` : ''}</div>
          </button>`;
        })}
      </div>
      <p class="muted" style="margin:0">${Object.keys(a.mirror).length ? `East-facing directions are flips (${Object.entries(a.mirror).map(([t, s]) => `${t} ← ${s}`).join(', ')}): asset_set_mirror "generate" draws every one, for one-sided designs.` : 'Every direction is drawn.'}</p>
      <${RecipeBar} assetId=${a.id} only=${['new-prop', 'new-character', 'vehicle-directions']} onDone=${reload} />
    </div>
    ${candidates}
  `;
}

const sourceOf = spec =>
  spec.derived ? `${spec.derived.variant} of ${spec.derived.from}` : spec.rendered ? `rendered (${spec.rendered.output}${spec.rendered.motion ? `, ${spec.rendered.motion}` : ''})` : spec.motion ? `3D motion ${spec.motion.id}` : spec.skeleton ? `skeleton ${spec.skeleton.id}/${spec.skeleton.animation}` : spec.action ?? '';

function Animations({ d, reload, show, recipes }) {
  const a = d.asset;
  const drawn = a.directions.filter(x => !a.mirror[x]);
  const names = [...new Set([...Object.keys(a.animations), ...Object.keys(d.raw ?? {})])].sort();
  return html`<div class="card stack">
    <h2>Animations</h2>
    ${!names.length && html`<p class="muted">None yet.</p>`}
    ${names.length > 0 &&
    html`<table>
      <tr><th>Animation</th><th>Frames</th><th>fps</th><th>Mode</th><th>Drawn from</th><th>Directions</th><th></th></tr>
      ${names.map(n => {
        const spec = a.animations[n] ?? {};
        const missing = drawn.filter(x => !d.raw?.[n]?.[x] && !d.frames?.[n]?.[x]);
        const motion = spec.motion?.id ?? spec.rendered?.motion;
        const fixLoop = motion && recipes.map.get('fix-loop');
        return html`<tr key=${n}>
          <td><button class="link" onClick=${() => show({ anim: n })}>${n}</button></td>
          <td>${spec.frames ?? ''}</td><td>${spec.fps ?? ''}</td><td>${spec.mode ?? ''}</td>
          <td class="clip" title=${sourceOf(spec)}>${sourceOf(spec)}</td>
          <td>${missing.length ? html`<span class="warn-text">no ${missing.join(', ')}</span>` : 'all'}</td>
          <td>${fixLoop && html`<${RecipeButton} recipe=${fixLoop} args=${{ motion, assetId: a.id, animation: n }} onDone=${reload} />`}</td>
        </tr>`;
      })}
    </table>`}
    <${RecipeBar} assetId=${a.id} only=${['add-animation']} onDone=${reload} />
  </div>`;
}

function ModelTab({ d, reload }) {
  const a = d.asset;
  const rig = a.model?.rig;
  return html`
    <${ModelCard} assetId=${a.id} />
    <div class="card stack">
      <h2>Rig</h2>
      ${rig
        ? html`<dl class="kv">
            <dt>source</dt><dd>${rig.source ?? ''}</dd>
            ${rig.clips && html`<dt>clips</dt><dd>${Object.keys(rig.clips).join(', ') || 'none'}</dd>`}
          </dl>`
        : html`<p class="muted" style="margin:0">No rig. rig_model rigs the model (Ludo, or Meshy through fal), so library motions can play on it.</p>`}
      <div class="row">
        <a class="button" href=${`#/studio/model/${encodeURIComponent(a.id)}`}>Open in the Model studio</a>
        ${a.kind === 'character' && html`<a class="button" href=${`#/studio/joints/${encodeURIComponent(a.id)}`}>Joints</a>`}
      </div>
      <${RecipeBar} assetId=${a.id} only=${['vehicle-directions']} onDone=${reload} />
    </div>
  `;
}

const effectText = e =>
  Object.entries(e)
    .filter(([k, v]) => k !== 'type' && k !== 'off' && v !== undefined && typeof v !== 'object')
    .map(([k, v]) => `${k} ${v}`)
    .join(' · ');

function Finishing({ d, reload, at }) {
  const a = d.asset;
  const [busy, setBusy] = useState();
  const [previews, setPreviews] = useState({});
  const [error, setError] = useState();
  const toggle = async (key, body) => {
    setBusy(key);
    setError(undefined);
    try {
      await api(`assets/${encodeURIComponent(a.id)}/effects`, { method: 'POST', body });
      await reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(undefined);
    }
  };
  const preview = async (key, body) => {
    try {
      const r = await api(`assets/${encodeURIComponent(a.id)}/effects/preview`, { method: 'POST', body: { ...body, at } });
      setPreviews(p => ({ ...p, [key]: r.image }));
    } catch (e) {
      setError(e.message);
    }
  };
  const row = (key, label, item, body) => html`<li key=${key} class=${item.off ? 'off' : ''}>
    <label class="row"><input type="checkbox" checked=${!item.off} disabled=${busy === key} onChange=${e => toggle(key, { ...body, off: !e.target.checked })} /> <strong>${label}</strong></label>
    <span class="muted">${effectText(item.effect ?? item)}</span>
    <button onClick=${() => preview(key, body)}>Preview</button>
    ${previews[key] && html`<img class=${`pix checker effect-preview${d.pixel ? ' crisp' : ''}`} src=${previews[key]} alt=${`${label} preview`} />`}
  </li>`;
  return html`
    <div class="card stack">
      <h2>Effects and variants</h2>
      <p class="muted" style="margin:0">Effects are baked into every normalised frame; variants make extra animations (walk → walk-hit). Turning one off keeps it on the record and re-normalises without it. Preview shows it alone on the frame in the viewer.</p>
      ${!a.effects.length && !Object.keys(a.variants).length && html`<p class="muted">None. Ask Claude for an outline, drop shadow, hit flash, silhouette or palette swap.</p>`}
      <ul class="effects">
        ${a.effects.map((e, i) => row(`e${i}`, e.type.replace('_', ' '), e, { index: i }))}
        ${Object.entries(a.variants).map(([name, v]) => row(`v:${name}`, `variant ${name} (${v.effect.type.replace('_', ' ')})`, v, { variant: name }))}
      </ul>
      ${error && html`<p class="error-box">${error}</p>`}
    </div>
    <div class="card">
      <h2>Normal maps, collision, pixelate</h2>
      <dl class="kv">
        <dt>normal map</dt><dd>${a.normalMap ? effectText(a.normalMap) || 'on' : html`<span class="muted">none (normal_map)</span>`}</dd>
        <dt>collision</dt><dd>${a.collision ? `${a.collision.type}${a.collision.type === 'rect' ? ` ${a.collision.width}×${a.collision.height}` : ''}` : html`<span class="muted">none (collision_shape)</span>`}${Object.entries(a.collisions ?? {}).map(([anim, c]) => html`<div class="muted">${anim}: ${c.directions ? `per direction (${Object.keys(c.directions).join(' ')})` : c.shape?.type ?? ''}${c.frames ? `, frames ${c.frames.join(', ')}` : ''}</div>`)}</dd>
        <dt>pixelate</dt><dd>${a.pixelate ? effectText(a.pixelate) || 'on' : html`<span class="muted">none (pixelate)</span>`}</dd>
        <dt>cut-out</dt><dd>${a.cutout ? 'set' : html`<span class="muted">none (export_cutout)</span>`}</dd>
      </dl>
    </div>
  `;
}

function ExportTab({ d, reload }) {
  const a = d.asset;
  const e = d.export ?? { exported: false };
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState();
  const [error, setError] = useState();
  const go = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setResult(await api(`assets/${encodeURIComponent(a.id)}/export`, { method: 'POST', body: {} }));
      await reload();
    } catch (x) {
      setError(x.message);
    } finally {
      setBusy(false);
    }
  };
  return html`<div class="card stack">
    <h2>Export</h2>
    <p style="margin:0">${!e.exported ? 'Not exported yet.' : e.stale ? html`<span class="warn-text">Changed since ${fmtTime(e.exportedAt)}:</span> ${e.changesSince.join('; ')}` : `Up to date (${fmtTime(e.exportedAt)}).`}</p>
    <div class="row">
      <button class="primary" disabled=${busy} title="Write the sheet, the content list fragment and the preview page (free)" onClick=${go}>${busy ? 'Exporting…' : e.exported ? 'Export again' : 'Export'}</button>
      ${e.exported && a.kind !== 'tileset' && html`<a class="button" href=${`#/ship/${encodeURIComponent(a.id)}`}>Export preview</a>`}
      <a href="#/ship">Every export</a>
    </div>
    ${result && html`<p class="muted" style="margin:0">Wrote ${result.sheet} and ${result.content}${result.warnings.length ? `; ${result.warnings.join('; ')}` : ''}.</p>`}
    ${error && html`<p class="error-box">${error}</p>`}
    <${RecipeBar} assetId=${a.id} only=${['audit-asset']} onDone=${reload} />
  </div>`;
}

/** The tab's content, below the viewer. `show` moves the viewer to an animation or direction. */
export function AssetTabs({ tab, d, reload, library, candidates, show, at }) {
  const recipes = useRecipes(d.asset.id);
  const done = () => (reload(), recipes.reload());
  const allowed = tabsFor(d.asset).map(([t]) => t);
  const t = allowed.includes(tab) ? tab : 'overview';
  return html`<div class="asset-tab stack">
    ${t === 'overview' && html`<${Overview} d=${d} library=${library} reload=${done} recipes=${recipes} />`}
    ${t === 'tiles' && html`<${TilesTab} d=${d} reload=${done} key=${d.asset.id} />`}
    ${t === 'directions' && html`<${Directions} d=${d} reload=${done} candidates=${candidates} show=${show} />`}
    ${t === 'animations' && html`<${Animations} d=${d} reload=${done} show=${show} recipes=${recipes} />`}
    ${t === 'model' && html`<${ModelTab} d=${d} reload=${done} />`}
    ${t === 'finishing' && html`<${Finishing} d=${d} reload=${done} at=${at} />`}
    ${t === 'export' && html`<${ExportTab} d=${d} reload=${done} />`}
    ${t === 'history' && html`<${History} assetId=${d.asset.id} embedded />`}
  </div>`;
}
