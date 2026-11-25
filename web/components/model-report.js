// The Model page's report card (SPEC §12 Phase 14): how well the model agrees
// with every still, the direction audit (the angle each still was really drawn
// at), and the models a tournament made, scored side by side. All free.
import { useEffect, useState } from 'preact/hooks';
import { html, api } from './core.js';

const pct = v => (v === undefined || v === null ? '–' : `${Math.round(v * 1000) / 10}%`);
const deg = v => `${Math.round(v)}°`;

export function ModelReport({ d, onData }) {
  const id = encodeURIComponent(d.asset.id);
  const [card, setCard] = useState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState();
  const [notes, setNotes] = useState([]);
  const [standings, setStandings] = useState();
  const load = () =>
    api(`assets/${id}/model/report`).then(setCard, e => setError(e.message));
  useEffect(() => {
    load();
  }, [d.model?.file, d.model?.score?.at]);

  const act = async (path, body) => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api(`assets/${id}/model/${path}`, { method: 'POST', body });
      setNotes(r.notes ?? []);
      if (r.standings) setStandings(r.standings);
      onData?.(r);
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const score = card?.score;
  const tournament = d.model?.tournament;
  const drawn = Object.entries(d.drawnAt ?? {});
  return html`<div class="stack">
    <div class="row" style="flex-wrap:wrap">
      <button class="primary" disabled=${busy} onClick=${() => act('audit', {})} title="Find the angle each still was really drawn at, against the model (free)">Audit directions</button>
      <button disabled=${busy} onClick=${() => act('score', {})} title="Score the model against every still (free)">Score the model</button>
      ${tournament && html`<button disabled=${busy} onClick=${() => act('score', { tournament, pick: true })} title="Score every model of the tournament and keep the best (free)">Score ${tournament} and keep the best</button>`}
      ${(d.history ?? []).length > 0 && html`<button disabled=${busy} onClick=${() => act('score', { all: true })} title="Score this model and every earlier one (free)">Score every model</button>`}
      ${busy && html`<span class="muted">Working…</span>`}
    </div>
    ${error && html`<p class="error-box">${error}</p>`}
    ${notes.length > 0 && html`<div class="notice">${notes.map(n => html`<div>${n}</div>`)}</div>`}

    ${drawn.length > 0 &&
    html`<div class="stack">
      <strong>Where each still was drawn</strong>
      <table class="table">
        <thead><tr><th>Still</th><th>Turned</th><th>Looking down</th><th>Overlap</th><th>Found by</th><th></th></tr></thead>
        <tbody>
          ${drawn.map(([key, v]) => {
            const dir = key.split('/')[1];
            const named = d.yaws[dir] ?? 0;
            let delta = ((((v.yaw - named) % 360) + 540) % 360) - 180;
            const off = Math.abs(delta) > (d.drawnOff ?? 22.5);
            const really = off ? nearestDirection(d, v.yaw) : undefined;
            return html`<tr class=${off ? 'warn-row' : ''}>
              <td>${key}</td>
              <td>${deg(v.yaw)}${Math.abs(delta) >= 1 ? html` <span class=${off ? 'warn-text' : 'muted'}>(${delta > 0 ? '+' : ''}${Math.round(delta)}° from ${dir})</span>` : ''}</td>
              <td>${deg(v.pitch)}</td>
              <td>${pct(v.iou)}</td>
              <td class="muted">${v.source}</td>
              <td>
                ${off && really && really !== dir && (d.asset.directions.includes(really) && !d.asset.mirror[really]
                  ? html`<button disabled=${busy} onClick=${() => act('audit', { rename: { from: dir, to: really } })} title=${`It was drawn as ${really}: swap it into ${really}`}>Rename to ${really}</button>`
                  : html`<span class="muted" title=${d.asset.mirror[really] ? `${really} is flipped from ${d.asset.mirror[really]}` : `${d.asset.id} has no ${really} direction`}>drawn as ${really}</span>`)}
                ${off && html` <button disabled=${busy} onClick=${() => act('audit', { keep: dir })} title="Keep it as a reference at the angle it shows, and draw the direction again">Keep as reference</button>`}
              </td>
            </tr>`;
          })}
        </tbody>
      </table>
    </div>`}

    ${score
      ? html`<div class="stack">
          <strong>Report card: ${card.source}</strong>
          <div class="row" style="gap:24px;flex-wrap:wrap">
            <span>Total <b>${Math.round(score.total * 1000) / 1000}</b></span>
            <span>Mean overlap <b>${pct(score.iou)}</b></span>
            <span>Colour distance <b>${Math.round(score.colour * 1000) / 1000}</b></span>
            <span title="How deep it is for its width: a flat model is a cut-out">Depth ${pct(score.flat.whole)} · head ${pct(score.flat.head)}</span>
            <span class="muted">scored ${new Date(score.at).toLocaleString()}</span>
          </div>
          <div class="report-grid">
            ${card.stills.map(
              s => html`<figure class="card report-still">
                <div class="row"><img class="checker" src=${s.still} alt=${`${s.key} still`} /><img class="checker" src=${s.render} alt=${`${s.key} model`} /></div>
                <figcaption><b>${s.key.split('/')[1]}</b> ${pct(s.iou)} at ${deg(s.yaw)}, ${deg(s.pitch)} down</figcaption>
              </figure>`
            )}
          </div>
        </div>`
      : html`<p class="muted">Not scored yet: <b>Score the model</b> measures it against every still, each at the angle it was drawn at.</p>`}

    ${standings &&
    html`<div class="stack">
      <strong>Standings</strong>
      <table class="table">
        <thead><tr><th></th><th>Model</th><th>Total</th><th>Overlap</th><th>Colour</th></tr></thead>
        <tbody>
          ${standings.map(
            (m, i) => html`<tr>
              <td>${i + 1}${m.current ? ' ✓' : ''}</td>
              <td>${m.source} <span class="muted">${m.file}</span></td>
              <td>${Math.round(m.score.total * 1000) / 1000}</td>
              <td>${pct(m.score.iou)}</td>
              <td>${Math.round(m.score.colour * 1000) / 1000}</td>
            </tr>`
          )}
        </tbody>
      </table>
    </div>`}

    ${(d.history ?? []).length > 0 &&
    html`<details>
      <summary>Earlier models (${d.history.length})</summary>
      <ul>
        ${d.history.map(m => html`<li>${m.source} <span class="muted">${m.file}${m.tournament ? ` · ${m.tournament}` : ''}${m.score ? ` · total ${Math.round(m.score.total * 1000) / 1000}, overlap ${pct(m.score.iou)}` : ''}</span></li>`)}
      </ul>
      <span class="muted">asset_revert puts an earlier one back.</span>
    </details>`}
  </div>`;
}

/** The asset's direction (or compass-16's) nearest a yaw */
function nearestDirection(d, yaw) {
  const names = [...d.asset.directions, ...(d.presets['compass-16'] ?? [])];
  let best;
  let bestD = Infinity;
  for (const n of names) {
    const y = d.yaws[n] ?? presetYawOf(n);
    if (y === undefined || y === null) continue;
    const dist = Math.abs(((((yaw - y) % 360) + 540) % 360) - 180);
    if (dist < bestD) {
      bestD = dist;
      best = n;
    }
  }
  return best;
}

const C16 = { s: 0, ssw: -22.5, sw: -45, wsw: -67.5, w: -90, wnw: -112.5, nw: -135, nnw: -157.5, n: 180, nne: 157.5, ne: 135, ene: 112.5, e: 90, ese: 67.5, se: 45, sse: 22.5 };
const presetYawOf = n => C16[n];
