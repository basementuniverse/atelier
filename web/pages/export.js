import { useEffect, useRef, useState } from 'preact/hooks';
import { html, useApi, fmtTime } from '../components/core.js';

/** The player, in a frame with no access to this page: it runs the game's own copy of the packages */
function ExportFrame({ bundle, frameHtml }) {
  const ref = useRef();
  const [height, setHeight] = useState(240);
  useEffect(() => {
    const frame = ref.current;
    const post = () => frame.contentWindow?.postMessage({ type: 'atelier-export', bundle }, '*');
    const on = e => {
      if (!frame.contentWindow || e.source !== frame.contentWindow) return;
      if (e.data?.type === 'atelier-export-ready') post();
      if (e.data?.type === 'atelier-export-size') setHeight(Math.min(4000, Math.max(120, Number(e.data.height) || 0)) + 8);
    };
    addEventListener('message', on);
    post(); // it may have said it was ready before this ran
    return () => removeEventListener('message', on);
  }, [bundle]);
  return html`<iframe ref=${ref} class="export-frame" title="Export preview" sandbox="allow-scripts" srcdoc=${frameHtml} style=${{ width: '100%', border: 0, height: `${height}px` }}></iframe>`;
}

export function ExportPage({ assetId }) {
  const bundle = useApi(`assets/${encodeURIComponent(assetId)}/export-preview`);
  const frame = useApi('export-frame');
  const error = bundle.error ?? frame.error;
  return html`
    <div class="row" style="margin-bottom:12px">
      <a class="back" href=${`#/asset/${encodeURIComponent(assetId)}`} title="Back to the asset" aria-label="Back to the asset">‹</a>
      <h1 style="margin:0">${assetId}: export preview</h1>
    </div>
    <p class="muted" style="margin-top:0">
      The exported content list (exports/${assetId}/${assetId}.content.json), loaded through content-manager → texture-atlas → sprite, as the game loads it.
      ${bundle.data?.exportedAt && ` Exported ${fmtTime(bundle.data.exportedAt)}.`}
      ${bundle.data && ` Packages: ${bundle.data.scripts.map(s => `${s.name} (${s.from})`).join(', ')}.`}
    </p>
    ${error && html`<p class="error-box">${error}</p>`}
    ${!error && !(bundle.data && frame.data) && html`<p class="muted">Loading…</p>`}
    ${bundle.data && frame.data && html`<div class="card"><${ExportFrame} bundle=${bundle.data} frameHtml=${frame.data.html} /></div>`}
  `;
}
