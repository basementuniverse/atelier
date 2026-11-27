import { html, api } from './core.js';
import { PoseEditor } from '../ui/pose.js';

// the editor and its drawing helpers are shared with the MCP Apps widget (web/ui/pose.js)
export { SIDES, jointColour, poseSegments, swapSides, samePose, PoseEditor } from '../ui/pose.js';

/** A pose request: the skeleton editor, answering Claude */
export function PoseRequest({ req, disabled, onSubmitted }) {
  return html`<${PoseEditor}
    starts=${req.payload.poses}
    stills=${req.stills}
    motions=${req.motions}
    initialMotion=${req.payload.motion}
    disabled=${disabled}
    preview=${body => api(`requests/${req.id}/preview`, { method: 'POST', body })}
    save=${async body => (await api(`requests/${req.id}`, { method: 'POST', body }), onSubmitted())}
    cancel=${async () => (await api(`requests/${req.id}/cancel`, { method: 'POST', body: {} }), onSubmitted())}
  />`;
}

// Joints and motions from the Asset page (Phase 6): applied now, redraws queued

/** Queue one pose task per animation whose frames were drawn from what changed */
export async function queueRedraws(groups, why) {
  const made = [];
  for (const g of groups) {
    made.push(
      await api('tasks', {
        method: 'POST',
        body: {
          kind: 'pose',
          title: `Redraw ${g.animation} of ${g.assetId}: ${why.short}`,
          assetId: g.assetId,
          scope: { stage: 'frames', animation: g.animation, ...(g.directions.length ? { directions: g.directions } : {}) },
          instructions: `${why.long} Redraw ${g.animation}${g.directions.length ? ` (${g.directions.join(', ')})` : ''} from the skeleton with animate_from_skeleton, then check it with qa_report.`,
          status: 'queued',
        },
      })
    );
  }
  return made;
}

export const motionProgress = (i, frames, mode) => (mode === 'repeat' ? i / frames : frames > 1 ? i / (frames - 1) : 0);
export const near = (a, b) => Math.abs(a - b) < 1e-6;
