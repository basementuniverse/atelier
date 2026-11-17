// Spend and balance meters: the Dashboard's Balances card and the usage widgets.
import { html, fmtAmount, fmtUsd, unitsText } from './common.js';

/** One bar per provider meter: what's left of the allowance */
export function BalanceList({ list }) {
  if (!list.length) return html`<p class="muted">No provider keys are set.</p>`;
  return list.map(
    b => html`<div class="balance">
      <div class="balance-head">
        <strong>${b.provider}</strong>
        ${b.plan && html`<span class="muted">${b.plan}</span>`}
        ${b.url && html`<a class="muted" href=${b.url} target="_blank" rel="noreferrer">account</a>`}
      </div>
      ${b.error && html`<p class="error-box">${b.error}</p>`}
      ${(b.meters ?? []).map(m => {
        const pct = m.total ? Math.max(0, Math.min(100, (m.remaining / m.total) * 100)) : undefined;
        return html`<div class="meter">
          <div class="bar" title=${pct != null ? `${Math.round(pct)}% left` : ''}>
            <div class=${`fill${pct != null && pct < 15 ? ' low' : ''}${m.estimate ? ' estimate' : ''}`} style=${`width:${pct ?? 100}%`}></div>
          </div>
          <div class="muted">
            ${fmtAmount(m.unit, m.remaining)} ${m.total != null ? `of ${fmtAmount(m.unit, m.total)} ` : ''}left
            ${m.resetsAt && ` · renews ${new Date(m.resetsAt).toLocaleDateString()}`}
            ${m.estimate && html` · <span title=${m.estimate}>estimate</span>`}
          </div>
        </div>`;
      })}
      ${b.note && html`<div class="muted" style="font-size:12px">${b.note}</div>`}
    </div>`
  );
}

/** Spend against a cap, as a bar that fills up (red once it's nearly reached) */
function CapBar({ label, spent, cap, detail }) {
  const pct = cap ? Math.max(0, Math.min(100, (spent / cap) * 100)) : undefined;
  return html`<div class="meter">
    <div class="row" style="justify-content:space-between;gap:6px"><strong>${label}</strong><span>${fmtUsd(spent)}${cap != null ? ` of ${fmtUsd(cap)}` : ''}</span></div>
    ${pct != null && html`<div class="bar" title=${`${Math.round(pct)}% of the cap`}><div class=${`fill spend${pct > 85 ? ' low' : ''}`} style=${`width:${pct}%`}></div></div>`}
    ${detail && html`<div class="muted">${detail}</div>`}
  </div>`;
}

/** Session, today, a queue run and all time, with their caps (budgetStatus) */
export function SpendMeters({ budget: b }) {
  return html`<div class="spend">
    <${CapBar} label="This session" spent=${b.session.usd} cap=${b.caps.perSessionUsd} detail=${`${b.session.calls} paid call(s) · ${unitsText(b.session.units)}`} />
    <${CapBar} label="Today" spent=${b.today?.usd ?? 0} cap=${b.caps.perDayUsd} detail=${`${b.today?.calls ?? 0} paid call(s) · ${unitsText(b.today?.units)}`} />
    ${b.run && html`<${CapBar} label="Queue run" spent=${b.run.spent.usd} cap=${b.run.budgetUsd} />`}
    <${CapBar} label="All time" spent=${b.allTime.usd} detail=${`${b.allTime.calls} paid call(s) · ${unitsText(b.allTime.units)}`} />
    ${b.exceeded?.length > 0 && html`<p class="error-box">Reached: ${b.exceeded.join(', ')}</p>`}
  </div>`;
}
