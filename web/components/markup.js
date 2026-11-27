
// the drawing helpers are shared with the MCP Apps widget (web/ui/marks.js)
export { MARK_COLOUR, nextMarkId, markLabel, drawBadge, drawMark, simplifyPoints } from '../ui/marks.js';
/** [tool, label, tip, key]: beside the viewer's V/H/Z */
export const MARK_TOOLS = [
  ['pin', 'Pin', 'Click to pin a note on a spot (P)', 'p'],
  ['box', 'Box', 'Drag a box round an area (R)', 'r'],
  ['stroke', 'Arrow', 'Drag a line, with an arrowhead if ticked (D)', 'd'],
  ['mask', 'Mask', 'Paint what Claude may change, on a raw frame (M). Alt or E erases.', 'm'],
  ['paint', 'Paint', 'Paint roughly what you want, on a raw frame (B). Alt or E erases.', 'b'],
  ['pick', 'Pick', 'Pick a paint colour from the frame (I)', 'i'],
];
export const NOTE_TOOLS = ['pin', 'box', 'stroke'];
export const LAYER_TOOLS = ['mask', 'paint'];

export const emptyMarkup = () => ({ stage: undefined, annotations: [], mask: null, paint: null, changed: { annotations: false, mask: false, paint: false } });
