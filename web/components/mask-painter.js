import { html, api } from './core.js';
import { MaskEditor } from '../ui/mask.js';

// the painter and its layer helpers are shared with the MCP Apps widget (web/ui/mask.js)
export { MASK_COLOUR, makeLayer, dab, strokeLayer, fillMask, layerEmpty, maskDataUrl, loadMaskLayer, loadPaintLayer, MaskEditor } from '../ui/mask.js';

/** A mask request: the painter, answering Claude */
export function MaskPainter({ req, disabled, onSubmitted }) {
  const { width, height, animation, direction, frame } = req.payload;
  return html`<${MaskEditor}
    image=${req.image}
    width=${width}
    height=${height}
    label=${`${animation} / ${direction}${frame > 1 ? ` · frame ${frame}` : ''}`}
    mask=${req.mask}
    disabled=${disabled}
    onSubmit=${async body => (await api(`requests/${req.id}`, { method: 'POST', body }), onSubmitted())}
    onCancel=${async () => (await api(`requests/${req.id}/cancel`, { method: 'POST', body: {} }), onSubmitted())}
  />`;
}
