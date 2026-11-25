import { useMemo } from 'preact/hooks';
import { AssetEditor } from '../components/asset-editor.js';
import { html, useApi, hashQuery } from '../components/core.js';

export function AssetPage({ id, tab }) {
  const query = useMemo(() => hashQuery(), []);
  const task = useApi(query.task ? `tasks/${query.task}` : null);
  if (query.task && task.error) return html`<p class="error-box">${task.error}</p>`;
  if (query.task && !task.data) return html`<p class="muted">Loading…</p>`;
  const t = task.data?.task;
  const at = t && (t.annotations[0]?.at ?? t.attachments.maskAt ?? t.attachments.paintoverAt);
  const [anim, dir, frame] = at?.split('/') ?? [t?.scope?.animation, t?.scope?.directions?.[0]];
  const onRaw = t && !t.annotations.length && (t.attachments.maskAt || t.attachments.paintoverAt);
  const initial = t ? { stage: onRaw ? 'raw' : t.scope?.stage, anim, dir, frame: frame ? Number(frame) : undefined } : undefined;
  return html`<${AssetEditor} assetId=${id} target=${t ? { task: task.data } : undefined} initial=${initial} tab=${tab} />`;
}

