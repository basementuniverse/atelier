// The review card (human_review in a widget): play the asset, then approve,
// request changes or reject with notes. Geometry stays in the web app.
import { useState } from 'preact/hooks';
import { html } from './common.js';

const DECISIONS = [
  { decision: 'approved', label: 'Approve', cls: 'primary' },
  { decision: 'changes', label: 'Request changes', cls: '' },
  { decision: 'rejected', label: 'Reject', cls: 'danger' },
];

/** The decision buttons and notes; `onSubmit({ decision, notes })` resolves or throws */
export function ReviewControls({ focus, onSubmit, disabled, webUrl }) {
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState();
  const submit = async decision => {
    if (decision === 'changes' && !notes.trim()) return setError('Say what to change in the notes.');
    setBusy(true);
    setError(undefined);
    try {
      await onSubmit({ decision, notes: notes.trim() || undefined });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return html`<div class="stack review-controls">
    ${focus && html`<p class="focus"><strong>Look at:</strong> ${focus}</p>`}
    <label>Notes for Claude<textarea value=${notes} disabled=${disabled} onInput=${e => setNotes(e.target.value)} placeholder="what's right, what to change" /></label>
    <div class="row">
      ${DECISIONS.map(d => html`<button type="button" class=${d.cls} disabled=${disabled || busy} onClick=${() => submit(d.decision)}>${d.label}</button>`)}
      ${webUrl && html`<a href=${webUrl} target="_blank" rel="noreferrer" class="muted">Pivot, baseline and points: open in the web app</a>`}
    </div>
    ${error && html`<p class="error-box">${error}</p>`}
  </div>`;
}
