// The candidate grid: the Gallery page's and the picker widget's.
import { useEffect } from 'preact/hooks';
import { html } from './common.js';

/**
 * Candidates to choose one from, by click or the keys 1–n. `selected` is
 * 1-based; `captions` replace the numbers under the images.
 */
export function CandidateGrid({ images, selected, onSelect, disabled, captions, pixel }) {
  useEffect(() => {
    const onKey = e => {
      const n = Number(e.key);
      if (!disabled && n >= 1 && n <= images.length && !['TEXTAREA', 'INPUT'].includes(e.target.tagName)) onSelect(n);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [disabled, images.length, onSelect]);
  // a big set (PixelLab's style matching gives up to 64 at small sizes) gets smaller tiles
  return html`<div class=${`gallery${images.length > 12 ? ' many' : ''}`}>
    ${images.map(
      (src, i) => html`<button
        type="button"
        class=${`cand ${selected === i + 1 ? 'sel' : ''}`}
        disabled=${disabled}
        aria-pressed=${selected === i + 1}
        onClick=${() => !disabled && onSelect(i + 1)}
      >
        <img class=${`checker${pixel === false ? '' : ' pix'}`} src=${src} alt=${`candidate ${i + 1}`} />
        <div>${captions?.[i] ?? i + 1}</div>
      </button>`
    )}
  </div>`;
}
