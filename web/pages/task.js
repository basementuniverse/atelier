import { useMemo, useState } from 'preact/hooks';
import { fmtUsd, unitsText } from '../ui/common.js';
import { html, api, useApi, hashQuery, fmtTime, readDataUrl } from '../components/core.js';
import { STATUS_LABEL, CompareViewer, TaskForm, formOf, FramePair } from '../components/tasks.js';
import { LessonCard } from '../components/notes.js';

export function TaskPage({ id, onChange }) {
  const isNew = id === 'new';
  const query = useMemo(() => hashQuery(), []);
  const task = useApi(isNew ? null : `tasks/${id}`, { interval: 4000 });
  const assets = useApi('assets');
  const open = useApi('tasks?status=draft,queued,claimed,review,blocked');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState();
  const [error, setError] = useState();
  const [reply, setReply] = useState('');
  const v = task.data;
  const t = v?.task;
  const initial = useMemo(() => formOf(t, isNew ? query : {}), [t?.rev, isNew]);
  const editable = isNew || ['draft', 'queued', 'blocked'].includes(t?.status);
  const others = (open.data ?? []).filter(x => x.id !== id);
  const pixel = (assets.data ?? []).find(a => a.id === t?.assetId)?.pixel;
  const qa = useApi(t?.status === 'review' && t.assetId ? `assets/${encodeURIComponent(t.assetId)}/qa` : null);
  const [seen, setSeen] = useState();

  const act = async (label, fn) => {
    setSaving(true);
    setError(undefined);
    setMessage(undefined);
    try {
      const r = await fn();
      setMessage(label);
      await task.reload();
      onChange?.();
      return r;
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  const save = (body, status) =>
    act(status === 'queued' ? 'Queued for Claude.' : 'Saved.', async () => {
      if (isNew) {
        const created = await api('tasks', { method: 'POST', body: { ...body, status } });
        location.hash = `#/task/${created.id}`;
        return created;
      }
      const saved = await api(`tasks/${id}`, { method: 'PATCH', body: { ...body, rev: t.rev } });
      if (status === 'queued') await api(`tasks/${id}/queue`, { method: 'POST', body: { rev: saved.rev } });
    });
  const post = (sub, label, extra = {}) => act(label, () => api(`tasks/${id}/${sub}`, { method: 'POST', body: { rev: t.rev, ...extra } }));
  const upload = async e => {
    const files = [...e.target.files];
    e.target.value = '';
    for (const file of files) {
      const data = await readDataUrl(file);
      const latest = await api(`tasks/${id}`);
      await act(`Added ${file.name}.`, () => api(`tasks/${id}/refs`, { method: 'POST', body: { name: file.name, data, rev: latest.rev } }));
    }
  };
  const removeRef = file => act('Removed.', () => api(`tasks/${id}`, { method: 'PATCH', body: { references: t.attachments.references.filter(r => r !== file), rev: t.rev } }));

  if (!isNew && task.error && !v) return html`<p class="error-box">${task.error}</p>`;
  if (!isNew && !v) return html`<p class="muted">Loading…</p>`;
  const lastQuestion = t?.status === 'blocked' ? [...t.thread].reverse().find(m => m.kind === 'question' || m.kind === 'plan') : undefined;

  return html`
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <div class="row">
        <a class="back" href="#/work/queue" title="Back to the queue" aria-label="Back to the queue">‹</a>
        <h1 style="margin:0">${isNew ? 'New task' : t.title}</h1>
      </div>
      ${!isNew && html`<div class="row">
        ${t.assetId && html`<a href=${`#/asset/${encodeURIComponent(t.assetId)}`}>${t.assetId}</a>`}
        <span class=${`pill ${t.status}`}>${t.status === 'claimed' && !v.claimLive ? 'stalled' : STATUS_LABEL[t.status]}</span>
      </div>`}
    </div>
    ${!isNew &&
    html`<p class="muted" style="margin-top:0">
      ${t.kind} · ${v.mode} · estimate ${v.estimate.text}${v.estimate.basis !== 'free' ? html` <span title=${v.estimate.note}>(?)</span>` : ''} · by ${t.createdBy} ${fmtTime(t.createdAt)}
      ${t.fromRequest && html` · from <a href=${`#/request/${t.fromRequest}`}>a review</a>`}
    </p>`}
    ${t?.status === 'claimed' &&
    html`<p class="notice">${v.claimLive ? `Claude is working on this (since ${fmtTime(t.claim.at)}).` : 'The session that claimed this has stopped. The next run takes it over.'}</p>`}
    ${lastQuestion && html`<div class="notice ask"><strong>${lastQuestion.kind === 'plan' ? 'Claude’s plan, waiting for your go-ahead' : 'Claude asks'}:</strong> ${lastQuestion.text}</div>`}
    ${message && html`<p class="muted">${message}</p>`}
    ${error && html`<p class="error-box">${error}</p>`}
    <div class="task-layout">
      <div class="stack">
        ${editable
          ? html`<${TaskForm} initial=${initial} assets=${assets.data ?? []} others=${others} onSave=${save} saving=${saving} isNew=${isNew} status=${t?.status} />`
          : html`<div class="card stack">
              <h2>What you asked</h2>
              ${t.scope && html`<div class="muted">${t.scope.stage} · ${t.scope.animation ?? 'every animation'} · ${t.scope.directions?.join(', ') ?? 'every direction'}${t.scope.frames ? ` · frames ${t.scope.frames[0]}–${t.scope.frames[1]}` : ''}</div>`}
              <p class="pre">${t.instructions || html`<span class="muted">No instructions.</span>`}</p>
              ${t.brief?.animations.length > 0 &&
              html`<ul class="brief-list">${t.brief.animations.map(a => html`<li><strong>${a.name}</strong> ${[a.frames && `${a.frames} frames`, a.fps && `${a.fps} fps`, a.motion && `from the ${a.motion} motion`, a.beats].filter(Boolean).join(' · ')}</li>`)}</ul>`}
            </div>`}
        ${!isNew &&
        (t.annotations.length > 0 || t.attachments.mask || t.attachments.paintover || (t.assetId && editable && t.kind !== 'brief')) &&
        html`<div class="card stack">
          <div class="row" style="justify-content:space-between">
            <h2 style="margin:0">Markup</h2>
            ${t.assetId && (editable || t.status === 'review') && html`<a class="button" href=${`#/asset/${encodeURIComponent(t.assetId)}?task=${t.id}`} title="Pins, boxes, arrows, a mask and a paint-over, on the asset viewer">${t.annotations.length || t.attachments.mask || t.attachments.paintover ? 'Edit on the asset' : 'Mark up on the asset'}</a>`}
          </div>
          ${!t.annotations.length && !t.attachments.mask && !t.attachments.paintover && html`<p class="muted" style="margin:0">None yet. Point at what you mean on the frames: pins, boxes and arrows with notes, a mask of what may change, or rough paint of what you want.</p>`}
          ${t.annotations.length > 0 &&
          html`<ol class="marks read">${t.annotations.map(a => html`<li><span class="mark-id">${a.id}</span><span>${a.note || html`<span class="muted">(no note)</span>`} <span class="muted">${a.type} · ${t.scope?.stage ?? 'frames'} ${a.at}</span></span></li>`)}</ol>`}
          ${(v.files.mask || v.files.paintover) &&
          html`<div class="row">
            ${v.files.mask && html`<figure class="ref"><img class="checker" src=${v.files.mask} alt="mask" /><figcaption class="muted">mask · raw ${t.attachments.maskAt ?? ''}</figcaption></figure>`}
            ${v.files.paintover && html`<figure class="ref"><img class="checker" src=${v.files.paintover} alt="paint-over" /><figcaption class="muted">paint-over · raw ${t.attachments.paintoverAt ?? ''}</figcaption></figure>`}
          </div>`}
          <div class="row">
            <button onClick=${async () => setSeen(await api(`tasks/${id}/preview`).catch(e => ({ images: [], missing: [e.message] })))}>${seen ? 'Refresh' : 'Preview'} what Claude sees</button>
            ${seen && html`<button class="link" onClick=${() => setSeen(undefined)}>hide</button>`}
          </div>
          ${seen &&
          html`<div class="stack seen">
            ${seen.images.map(i => html`<figure><img class="checker" src=${i.url} alt=${i.label} /><figcaption class="muted">${i.label}</figcaption></figure>`)}
            ${seen.missing.length > 0 && html`<p class="warn-text">Missing: ${seen.missing.join('; ')}</p>`}
            ${!seen.images.length && !seen.missing.length && html`<p class="muted">No pictures: Claude reads only the words.</p>`}
          </div>`}
        </div>`}
        ${!isNew && t.status === 'done' && t.result && !t.result.reverted && html`<${LessonCard} task=${t} key=${t.id} />`}
        ${!isNew && t.result &&
        html`<div class="card stack">
          <h2>Claude’s result</h2>
          <p class="pre">${t.result.summary}</p>
          <div class="muted">
            Spent ${t.result.usd != null ? fmtUsd(t.result.usd) : unitsText(t.result.units)} · ${fmtTime(t.result.at)}
            ${t.baseline && Object.keys(t.baseline).length > 0 && html` · baseline ${Object.entries(t.baseline).map(([k, g]) => `${k} ← ${g}`).join(', ')}`}
          </div>
          ${v.requests.length > 0 &&
          html`<div>${v.requests.map(r => html`<div><a href=${`#/request/${r.id}`}>${r.title}</a> <span class=${`pill ${r.status}`}>${r.status}</span></div>`)}</div>`}
          ${t.result.reverted &&
          html`<div class="notice">Rejected ${fmtTime(t.result.reverted.at)}: ${t.result.reverted.restored.length ? `put back ${t.result.reverted.restored.join(', ')}` : 'nothing to put back'}.${t.result.reverted.warnings.map(w => html`<div class="muted">${w}</div>`)}</div>`}
          ${t.status === 'review' &&
          html`<div class="stack">
            <div class="row">
              <button class="primary" disabled=${saving} onClick=${() => post('accept', 'Accepted.')}>Accept</button>
              <button disabled=${saving || !reply.trim()} title=${reply.trim() ? '' : 'Write what still needs changing below'} onClick=${() => post('reopen', 'Reopened: back in the queue.', { text: reply }).then(() => setReply(''))}>
                Reopen with note
              </button>
              ${t.assetId && html`<a class="button" href=${`#/asset/${encodeURIComponent(t.assetId)}?task=${t.id}`} title="Mark what's still wrong on the frames, then reopen">Reopen with markup</a>`}
              <button
                class="danger"
                disabled=${saving}
                title=${Object.keys(t.baseline ?? {}).length ? `Put back ${Object.keys(t.baseline).join(', ')} as they were, and close the task` : 'Close the task (there is no earlier generation to put back)'}
                onClick=${() => {
                  const parts = Object.keys(t.baseline ?? {});
                  if (!confirm(parts.length ? `Reject: put ${parts.join(', ')} back as they were when Claude started, and close the task?` : 'Reject: close the task? There is no earlier generation to put back.')) return;
                  act('Rejected.', async () => {
                    const r = await api(`tasks/${id}/reject`, { method: 'POST', body: { rev: t.rev, text: reply || undefined } });
                    setReply('');
                    if (r.warnings.length) setTimeout(() => setMessage(`Rejected. ${r.warnings.join(' ')}`));
                    return r;
                  });
                }}
              >
                Reject
              </button>
            </div>
          </div>`}
        </div>`}
        ${!isNew && v.frames.length > 0 &&
        html`<div class="card stack">
          <h2>${v.frames.some(p => p.before.length) ? 'Before and after' : 'Frames in scope'}</h2>
          ${v.frames.some(p => p.before.length && p.now.length) && html`<${CompareViewer} pairs=${v.frames} pixel=${pixel} />`}
          ${v.frames.slice(0, 8).map(p => html`<${FramePair} pair=${p} pixel=${pixel} />`)}
          ${v.frames.length > 8 && html`<div class="muted">and ${v.frames.length - 8} more</div>`}
          ${qa.data &&
          html`<div>
            <div class="row"><strong>QA now</strong><span class=${`pill ${qa.data.status}`} title="for the whole asset">${qa.data.status}</span></div>
            ${(() => {
              // the issues about the task's own animation (all of them when it covers every animation)
              const anim = t.scope?.animation;
              const issues = anim ? qa.data.issues.filter(i => i.where === anim || i.where.startsWith(`${anim}/`)) : qa.data.issues;
              const others = qa.data.issues.length - issues.length;
              return html`<ul class="issues">${issues.map(i => html`<li class=${i.level}>${i.where}: ${i.message}</li>`)}</ul>
                ${!issues.length && html`<p class="muted" style="margin:0">No issues${anim ? ` in ${anim}` : ''}.</p>`}
                ${others > 0 && html`<p class="muted" style="margin:0">${others} more about other animations: Run QA on the asset page.</p>`}`;
            })()}
          </div>`}
        </div>`}
      </div>
      ${!isNew &&
      html`<div class="stack">
        <div class="card stack">
          <h2>References</h2>
          ${!v.files.references.length && html`<p class="muted" style="margin:0">None. Drop in a concept, an earlier design or a screenshot.</p>`}
          <div class="row">
            ${v.files.references.map(
              r => html`<figure class="ref">
                ${r.url ? html`<a href=${r.url} target="_blank"><img class="checker" src=${r.url} alt=${r.file} /></a>` : html`<span class="muted">missing</span>`}
                <figcaption class="muted">${r.file.replace(/^refs\//, '')} ${editable && html`<a href="javascript:void 0" onClick=${() => removeRef(r.file)}>remove</a>`}</figcaption>
              </figure>`
            )}
          </div>
          ${editable && html`<label class="row" style="gap:6px">add <input type="file" accept="image/png,image/jpeg,image/webp" multiple onChange=${upload} /></label>`}
          ${v.files.styleReferences?.length > 0 &&
          html`<div class="stack" style="gap:4px">
            <div class="muted">Style references (art/style/)</div>
            <div class="row">
              ${v.files.styleReferences.map(r => html`<figure class="ref">${r.url ? html`<a href=${r.url} target="_blank"><img class="checker" src=${r.url} alt=${r.file} /></a>` : html`<span class="muted">missing</span>`}<figcaption class="muted">${r.file}</figcaption></figure>`)}
            </div>
          </div>`}
        </div>
        <div class="card stack">
          <h2>Thread</h2>
          ${!t.thread.length && html`<p class="muted" style="margin:0">Nothing yet. Claude writes here: questions, plans, what it did.</p>`}
          <ol class="thread">
            ${t.thread.map(
              m => html`<li class=${`from-${m.from} kind-${m.kind}`}>
                <div class="muted">${m.from === 'you' ? 'You' : 'Claude'}${m.kind !== 'note' ? ` · ${m.kind}` : ''} · ${fmtTime(m.at)}</div>
                <div class="pre">${m.text}</div>
              </li>`
            )}
          </ol>
          <textarea rows="3" value=${reply} onInput=${e => setReply(e.target.value)} placeholder=${t.status === 'blocked' ? 'Your answer (queues the task again)' : t.status === 'review' ? 'What still needs changing (for Reopen), or a note' : 'A note for Claude'} />
          <div class="row">
            ${t.status === 'blocked'
              ? html`<button class="primary" disabled=${saving || !reply.trim()} onClick=${() => post('answer', 'Answered: back in the queue.', { text: reply }).then(() => setReply(''))}>Answer and queue</button>`
              : html`<button disabled=${saving || !reply.trim()} onClick=${() => post('note', 'Noted.', { text: reply }).then(() => setReply(''))}>Add note</button>`}
          </div>
        </div>
        ${v.history.length > 0 &&
        html`<div class="card stack">
          <h2>Done for this task</h2>
          <table>
            ${v.history.map(
              e => html`<tr>
                <td class="nowrap muted">${fmtTime(e.time)}</td>
                <td>${e.op}${e.provider ? ` (${e.provider})` : ''}</td>
                <td class="mono"><a href=${`#/settings/history/${encodeURIComponent(t.assetId ?? '')}`}>${e.id}</a></td>
              </tr>`
            )}
          </table>
        </div>`}
        <div class="card stack">
          <div class="row">
            ${t.status === 'draft' && html`<button class="primary" disabled=${saving} onClick=${() => post('queue', 'Queued for Claude.')}>Queue it</button>`}
            ${!['done', 'cancelled'].includes(t.status) && html`<button class="danger" disabled=${saving} onClick=${() => post('cancel', 'Cancelled.')}>Cancel task</button>`}
          </div>
          <div class="muted mono">${t.id} · rev ${t.rev} · art/tasks/${t.id}/</div>
        </div>
      </div>`}
    </div>
  `;
}

// Requests
