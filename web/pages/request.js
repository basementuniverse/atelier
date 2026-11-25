import { useState } from 'preact/hooks';
import { ModelPage } from './model.js';
import { CandidateGrid } from '../ui/gallery.js';
import { AssetEditor } from '../components/asset-editor.js';
import { html, api, useApi } from '../components/core.js';
import { MaskPainter } from '../components/mask-painter.js';
import { PoseRequest } from '../components/pose-editor.js';

export function RequestPage({ id, onDone }) {
  const req = useApi(`requests/${id}`);
  if (req.error) return html`<p class="error-box">${req.error}</p>`;
  const r = req.data;
  if (!r) return html`<p class="muted">Loading…</p>`;
  const finished = r.status !== 'pending';
  return html`
    <div class="row" style="justify-content:space-between">
      <h1>${r.title}</h1>
      <span class=${`pill ${r.status}`}>${r.status}</span>
    </div>
    ${r.payload?.focus && html`<p>${r.payload.focus}</p>`}
    ${finished &&
    html`<div class="notice" style="margin-bottom:16px">
      ${r.status === 'done' ? 'Submitted — Claude will pick this up with job_wait.' : 'This request was cancelled.'}
      ${r.result && html`<pre style="margin:8px 0 0;font-size:12px">${JSON.stringify(r.result, null, 2)}</pre>`}
    </div>`}
    ${r.kind === 'pick'
      ? html`<${Gallery} req=${r} disabled=${finished} onSubmitted=${() => (req.reload(), onDone?.())} />`
      : r.kind === 'mask'
        ? html`<${MaskPainter} req=${r} disabled=${finished} onSubmitted=${() => (req.reload(), onDone?.())} />`
        : r.kind === 'pose'
          ? html`<${PoseRequest} req=${r} disabled=${finished} onSubmitted=${() => (req.reload(), onDone?.())} />`
          : r.kind === 'model'
            ? html`<${ModelPage} assetId=${r.assetId} request=${r} onSubmitted=${() => (req.reload(), onDone?.())} />`
          : r.kind === 'annotate' || r.kind === 'look'
            ? html`<${AssetEditor}
                assetId=${r.assetId}
                target=${{ request: r }}
                initial=${{ stage: r.payload.stage, anim: r.payload.animation, dir: r.payload.direction, frame: r.payload.frame }}
                onReviewed=${() => (req.reload(), onDone?.())}
              />`
            : html`<${AssetEditor} assetId=${r.assetId} review=${finished ? undefined : r} onReviewed=${() => (req.reload(), onDone?.())} />`}
  `;
}

export function Gallery({ req, disabled, onSubmitted }) {
  const [sel, setSel] = useState(req.result?.index ?? null);
  const [note, setNote] = useState('');
  const [error, setError] = useState();
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await api(`requests/${req.id}`, { method: 'POST', body: { index: sel, note: note || undefined } });
      onSubmitted();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const t = req.payload.target ?? {};
  return html`
    <p class="muted">
      Goes to <strong>${t.animation ?? 'stand'} / ${t.direction ?? '—'}</strong>${t.provider ? ` · from ${t.provider}` : ''}. Click a candidate (or press
      1–${req.candidates.length}).
    </p>
    <${CandidateGrid} images=${req.candidates} selected=${sel} onSelect=${setSel} disabled=${disabled} />
    ${!disabled &&
    html`<div class="card stack" style="margin-top:16px">
      <label>Note for Claude (optional)<textarea value=${note} onInput=${e => setNote(e.target.value)} placeholder="e.g. good silhouette, but make the shield bigger" /></label>
      <div class="row">
        <button class="primary" disabled=${!sel || busy} onClick=${submit}>Use candidate ${sel ?? ''}</button>
        <button class="danger" disabled=${busy} onClick=${async () => (await api(`requests/${req.id}/cancel`, { method: 'POST', body: {} }), onSubmitted())}>
          None of these
        </button>
      </div>
      ${error && html`<p class="error-box">${error}</p>`}
    </div>`}
  `;
}

// Mask painter: paint the area of a frame that edit_image may change
