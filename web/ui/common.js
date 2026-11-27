// Shared by the web app and the MCP Apps widget (SPEC §12, Phase 10). These
// modules import only preact, preact/hooks, htm and each other, so the widget's
// linker (src/mcp/bundle.ts) can join them into one document.
import { h } from 'preact';
import htm from 'htm';

export const html = htm.bind(h);

/** Load images (URLs or data URLs); one that fails to load comes back null */
export function loadImages(urls) {
  return Promise.all(
    urls.map(
      src =>
        new Promise(resolve => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = src;
        })
    )
  );
}

export const fmtUsd = n => `$${(n ?? 0).toFixed(2)}`;
export const fmtAmount = (unit, n) => (unit === 'usd' ? fmtUsd(n) : `${Math.round(n * 100) / 100} ${unit}`);
export const unitsText = units =>
  Object.entries(units ?? {})
    .map(([k, v]) => `${Math.round(v * 1000) / 1000} ${k}`)
    .join(' · ') || 'nothing yet';

/** The words that start a queue run, as the Queue page copies them */
export function runPrompt(ids, budget) {
  const which = ids.length ? `the queued tasks ${ids.join(', ')}` : 'the queued tasks';
  return `Using Atelier, complete ${which}${budget ? ` within a budget of $${budget}` : ''}.`;
}

/** Frame numbers (1-based) a QA message names: "frame(s) 3, 5", "frames 2–4" */
export function framesNamed(message) {
  const m = String(message).match(/frames?(?:\(s\))?\s+((?:\d+\s*(?:[–-]\s*\d+)?\s*(?:,\s*|\s+and\s+)?)+)/i);
  if (!m) return [];
  const out = [];
  for (const part of m[1].split(/,|\band\b/)) {
    const r = part.trim().match(/^(\d+)(?:\s*[–-]\s*(\d+))?$/);
    if (!r) continue;
    const a = Number(r[1]);
    const b = r[2] ? Number(r[2]) : a;
    for (let n = a; n <= b && n - a < 200; n++) out.push(n);
  }
  return out;
}

/** The QA issues about one animation and direction (or the whole animation, or the asset) */
export function issuesAt(issues, animation, direction) {
  return (issues ?? []).filter(i => i.where === `${animation}/${direction}` || i.where === animation);
}
