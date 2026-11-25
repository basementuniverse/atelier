// Next steps (Phase 12): pure rules from what's on disk, in the records and in the database to
// what to do next, for one asset or the whole project. Served as GET /api/next, the free tool
// next_steps, and inside project_status.
import type { Project } from './project.js';
import type { AssetRecord } from './schema.js';
import { assetStage, stageContext, type AssetStage, type StageContext } from './stage.js';
import { cameraNote } from './models.js';
import { getMotion, hasMotion, seamReport, SEAM_WARN_STEPS } from './motions.js';
import { listTasks } from './tasks.js';
import { isReferenceKind } from './references.js';
import { anchorGaps } from './kit.js';
import { DRAWN_OFF, directionOfYaw } from './audit.js';
import { yawOf } from './directions.js';

const wrapYaw = (d: number) => {
  let v = ((d % 360) + 360) % 360;
  if (v > 180) v -= 360;
  return v;
};

/** a recipe to run, a page of the web app to open, or words to give Claude */
export type SuggestionAction =
  | { kind: 'recipe'; recipe: string; args: Record<string, unknown>; label?: string }
  | { kind: 'page'; route: string; label?: string }
  | { kind: 'prompt'; text: string; label?: string };

export type Suggestion = {
  /** stable across calls: "<asset>:<rule>[:<detail>]" or "project:<rule>" */
  id: string;
  /** you: waiting on you · fix: something is wrong or out of date · next: the next step forward */
  level: 'you' | 'fix' | 'next';
  text: string;
  assetId?: string;
  action?: SuggestionAction;
  /** a QA issue this came from: the web app's Fix this queues a task scoped to it */
  issue?: { where: string; message: string };
};

/** A fit below this overlap is worth another look (SPEC §12, Phase 12) */
export const FIT_IOU_WARN = 0.85;

const recipe = (id: string, args: Record<string, unknown>, label?: string): SuggestionAction => ({ kind: 'recipe', recipe: id, args, label });
const page = (route: string, label?: string): SuggestionAction => ({ kind: 'page', route, label });

/** What moves an asset to its next stage */
function forwardStep(asset: AssetRecord, s: AssetStage): Suggestion | undefined {
  const next = s.next;
  if (!next) return undefined;
  const id = `${asset.id}:stage:${next.id}`;
  const base = { id, level: 'next' as const, assetId: asset.id };
  const prop = !['character', 'reference', 'scene', 'tileset'].includes(asset.kind);
  switch (next.id) {
    case 'stills':
      if (asset.kind === 'kit') return { ...base, text: `${asset.id} has no parts yet`, action: recipe('kit-add-part', { assetId: asset.id }) };
      if (isReferenceKind(asset)) return { ...base, text: `${asset.id} has no images yet: add some on its page, or cut them from a mockup`, action: page(`asset/${asset.id}`) };
      return {
        ...base,
        text: `Draw ${asset.id}'s still`,
        action: asset.kind === 'character' ? recipe('new-character', { assetId: asset.id }) : prop ? recipe('new-prop', { assetId: asset.id }) : undefined,
      };
    case 'directions':
      return {
        ...base,
        text: `${asset.id} needs ${next.needs}`,
        action:
          asset.kind === 'object'
            ? recipe('vehicle-directions', { assetId: asset.id })
            : { kind: 'prompt', text: `Using Atelier, draw ${asset.id}'s other directions from its still (generate_rotation), then normalise and QA.` },
      };
    case 'model':
      return { ...base, text: `${asset.id} needs ${next.needs}`, action: s.facts.model ? page(`studio/model/${asset.id}`, 'Open the Model page') : recipe('vehicle-directions', { assetId: asset.id }) };
    case 'animated': {
      const missing = Object.keys(s.facts.missingFrames);
      const name = missing[0];
      return { ...base, text: missing.length ? `${asset.id} needs ${next.needs}` : `${asset.id} has no animation yet`, action: recipe('add-animation', { assetId: asset.id, ...(name ? { animation: name } : {}) }) };
    }
    case 'checked':
      if (asset.kind === 'kit') return { ...base, text: `${asset.id} needs ${next.needs}`, action: page(`studio/${asset.id}`, 'Sweep it in the Studio') };
      return { ...base, text: `${asset.id} needs ${next.needs}`, action: recipe('audit-asset', { assetId: asset.id }) };
    case 'approved':
      return { ...base, level: 'you', text: `${asset.id} is ready for your approval`, action: page(`asset/${asset.id}/overview`, 'Review it') };
    case 'exported':
      return { ...base, text: `${asset.id} needs ${next.needs}`, action: page(`asset/${asset.id}/export`, 'Export it') };
    default:
      return undefined;
  }
}

/** The next steps for one asset, most pressing first */
export function assetNextSteps(project: Project, asset: AssetRecord, stage?: AssetStage, ctx?: StageContext): Suggestion[] {
  const s = stage ?? assetStage(project, asset, ctx);
  const f = s.facts;
  const out: Suggestion[] = [];
  const id = (rule: string) => `${asset.id}:${rule}`;

  // QA: out of date, or failing
  if (f.qa && !f.qaCurrent) {
    out.push({ id: id('qa-stale'), level: 'fix', assetId: asset.id, text: `${asset.id}'s frames changed since its last QA (${f.qa.at.slice(0, 16).replace('T', ' ')})`, action: recipe('audit-asset', { assetId: asset.id }, 'Check again') });
  } else if (f.qa && f.qa.status === 'fail') {
    for (const [n, i] of f.qa.issues.filter(i => i.level === 'error').entries()) {
      out.push({ id: id(`qa:${n}`), level: 'fix', assetId: asset.id, text: `QA: ${i.where}: ${i.message}`, issue: { where: i.where, message: i.message }, action: page(`asset/${asset.id}/overview`) });
    }
  }

  // the export
  if (f.export.exported && f.export.stale) {
    out.push({
      id: id('export-stale'),
      level: 'fix',
      assetId: asset.id,
      text: `${asset.id}'s export is older than the asset (${f.export.changesSince.slice(0, 3).join('; ')}${f.export.changesSince.length > 3 ? '; …' : ''})`,
      action: page(`asset/${asset.id}/export`, 'Export again'),
    });
  }

  // the model and its fit
  if (f.model && asset.model) {
    const fit = asset.model.fit;
    if (!fit) out.push({ id: id('model-unfitted'), level: 'fix', assetId: asset.id, text: `${asset.id}'s model isn't fitted to its still`, action: page(`studio/model/${asset.id}`, 'Fit it') });
    else {
      if (fit.iou < FIT_IOU_WARN) out.push({ id: id('model-fit'), level: 'fix', assetId: asset.id, text: `${asset.id}'s model fits its still at only ${Math.round(fit.iou * 100)}% overlap`, action: page(`studio/model/${asset.id}`, 'Look at the fit') });
      const camera = cameraNote(project, asset, fit);
      if (camera) out.push({ id: id('model-camera'), level: 'fix', assetId: asset.id, text: camera, action: page('direction', 'Cameras') });
    }
  }

  // a still drawn as another direction than its name (Phase 14's direction_audit, asset.drawnAt)
  for (const [key, v] of Object.entries(asset.drawnAt ?? {})) {
    const direction = key.split('/')[1];
    const named = yawOf(direction);
    if (named === undefined) continue;
    const delta = wrapYaw(v.yaw - named);
    if (Math.abs(delta) <= DRAWN_OFF) continue;
    const really = directionOfYaw(asset, v.yaw);
    out.push({
      id: id(`drawn:${key}`),
      level: 'fix',
      assetId: asset.id,
      text: `${asset.id}'s ${key} was drawn at ${Math.round(v.yaw)}° (${really}), not ${named}°`,
      action: { kind: 'prompt', text: `Using Atelier, direction_audit { assetId: "${asset.id}", rename: { from: "${direction}", to: "${really}" } }, or keep it as a reference at its real angle ({ keepAsReference: "${direction}" }).` },
    });
  }

  // briefs and directions
  for (const name of f.briefOnly) {
    out.push({ id: id(`brief:${name}`), level: 'next', assetId: asset.id, text: `${asset.id}'s brief asks for "${name}", which has no frames yet`, action: recipe('add-animation', { assetId: asset.id, animation: name }) });
  }
  const raw = project.framesOnDisk(asset.id, 'raw');
  const drawnSomewhere = new Set(Object.values(raw).flatMap(dirs => Object.keys(dirs)).filter(d => f.drawn.includes(d)));
  for (const [anim, dirs] of Object.entries(raw)) {
    if (anim === f.still || asset.animations[anim]?.derived) continue;
    const missing = [...drawnSomewhere].filter(d => !dirs[d]);
    if (missing.length && missing.length < drawnSomewhere.size) {
      out.push({ id: id(`missing:${anim}`), level: 'fix', assetId: asset.id, text: `${anim} has no ${missing.join(', ')}, which other animations of ${asset.id} have`, action: recipe('add-animation', { assetId: asset.id, animation: anim }) });
    }
  }

  // a loop drawn from a motion whose seam jumps
  const seen = new Set<string>();
  for (const [anim, spec] of Object.entries(asset.animations)) {
    const motionId = spec.motion?.id ?? spec.rendered?.motion;
    if (!motionId || seen.has(motionId) || !hasMotion(project, motionId)) continue;
    seen.add(motionId);
    try {
      const motion = getMotion(project, motionId).motion;
      if (!motion.loop || motion.frames < 4) continue;
      const r = seamReport(motion);
      if (r.steps > SEAM_WARN_STEPS) {
        out.push({ id: id(`seam:${motionId}`), level: 'fix', assetId: asset.id, text: `${anim} was drawn from "${motionId}", whose loop seam jumps ${r.steps} typical steps`, action: recipe('fix-loop', { motion: motionId, assetId: asset.id, animation: anim }) });
      }
    } catch {
      // an unreadable motion is the Motions page's to report
    }
  }

  // a kit (Phase 13): bodies whose frames have no anchors (or other counts), and what its last sweep found
  if (asset.kind === 'kit' && asset.kit) {
    const gaps = anchorGaps(project, asset.id);
    const bodies = [...new Set(gaps.map(g => g.body))];
    if (gaps.length) {
      out.push({
        id: id('anchors'),
        level: 'fix',
        assetId: asset.id,
        text: `${asset.id}: ${gaps.length} body animation/direction(s) without anchors for every frame (${gaps.slice(0, 3).map(g => `${g.body} ${g.animation}/${g.direction}`).join(', ')}${gaps.length > 3 ? ', …' : ''}), so their heads aren't locked`,
        action: { kind: 'prompt', text: `Using Atelier, kit_update { id: "${asset.id}", track: ${JSON.stringify(bodies)} }.` },
      });
    }
    const sweep = asset.kit.sweep;
    if (sweep?.issues.length) {
      const kinds = [...new Set(sweep.issues.map(i => i.kind))];
      out.push({ id: id('sweep'), level: 'fix', assetId: asset.id, text: `${asset.id}'s last sweep found ${sweep.issues.length} issue(s) (${kinds.join(', ')})`, action: page(`studio/${asset.id}`, 'Open the Studio') });
    }
  }

  // pending work for this asset
  const pending = project.pending(asset.id).length;
  if (pending) out.push({ id: id('pending'), level: 'next', assetId: asset.id, text: `${pending} provider job(s) for ${asset.id} still running: job_wait collects them`, action: { kind: 'prompt', text: `Using Atelier, collect the pending jobs for ${asset.id} (job_wait).` } });

  // the way forward, unless a request or a recipe run for the asset is already under way, or a fix above does the same
  const db = project.db();
  const underWay = db.requests({ status: 'pending' }).some(r => r.assetId === asset.id) || db.runs({ status: ['running', 'waiting'], assetId: asset.id }).length > 0;
  const forward = underWay ? undefined : forwardStep(asset, s);
  const same = (x?: SuggestionAction, y?: SuggestionAction) => !!x && !!y && JSON.stringify({ ...x, label: undefined }) === JSON.stringify({ ...y, label: undefined });
  if (forward && !out.some(o => same(o.action, forward.action))) out.push(forward);
  return out;
}

/** The project's next steps: what waits for you first, then fixes, then each asset's way forward */
export function projectNextSteps(project: Project, opts: { assetId?: string } = {}): Suggestion[] {
  if (opts.assetId) return assetNextSteps(project, project.asset(opts.assetId));
  const out: Suggestion[] = [];
  const db = project.db();
  for (const r of db.requests({ status: 'pending' })) {
    out.push({ id: `project:request:${r.id}`, level: 'you', assetId: r.assetId, text: r.title, action: page(`request/${r.id}`, 'Open') });
  }
  const tasks = listTasks(project, { status: ['review', 'blocked'] });
  for (const t of tasks) {
    out.push({
      id: `project:task:${t.id}`,
      level: 'you',
      assetId: t.assetId,
      text: t.status === 'review' ? `Review "${t.title}"` : `Claude asks about "${t.title}"`,
      action: page(`task/${t.id}`, t.status === 'review' ? 'Review' : 'Answer'),
    });
  }
  const ctx = stageContext(project);
  const rank = { you: 0, fix: 1, next: 2 };
  const perAsset = project.listAssets().flatMap(a => assetNextSteps(project, a, undefined, ctx));
  return [...out, ...perAsset.sort((a, b) => rank[a.level] - rank[b.level])];
}

/** Suggestions as lines for a tool result */
export function formatSuggestions(list: Suggestion[], limit = 40): string {
  if (!list.length) return 'Nothing to do: every asset is at its last stage.';
  const mark = { you: '→ you:', fix: '! fix:', next: '· next:' };
  const lines = list.slice(0, limit).map(s => {
    const a = s.action;
    const how = !a ? '' : a.kind === 'recipe' ? ` [recipe ${a.recipe}${Object.keys(a.args).length ? ` ${JSON.stringify(a.args)}` : ''}]` : a.kind === 'page' ? ` [web app #/${a.route}]` : '';
    return `${mark[s.level]} ${s.text}${how}`;
  });
  if (list.length > limit) lines.push(`… and ${list.length - limit} more`);
  return lines.join('\n');
}
