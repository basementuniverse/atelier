import sharp, { type OverlayOptions } from 'sharp';
import { alphaBBox, blank, blit, decode, encode } from './raw.js';

/** Cut a sprite sheet into cells, left-to-right then top-to-bottom. */
export async function sliceGrid(
  input: Buffer | string,
  grid: { columns?: number; rows?: number; cellWidth?: number; cellHeight?: number },
  opts: { skipEmpty?: boolean; count?: number } = {}
): Promise<Buffer[]> {
  const img = await decode(input);
  const cellWidth = grid.cellWidth ?? Math.floor(img.width / (grid.columns ?? 1));
  const cellHeight = grid.cellHeight ?? Math.floor(img.height / (grid.rows ?? 1));
  if (cellWidth <= 0 || cellHeight <= 0) throw new Error('Invalid grid');
  const columns = Math.floor(img.width / cellWidth);
  const rows = Math.floor(img.height / cellHeight);
  const out: Buffer[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const cell = blank(cellWidth, cellHeight);
      blit(
        // crop by blitting with a negative offset
        img,
        cell,
        -c * cellWidth,
        -r * cellHeight,
        255
      );
      if (opts.skipEmpty && !alphaBBox(cell)) continue;
      out.push(await encode(cell));
      if (opts.count && out.length >= opts.count) return out;
    }
  }
  return out;
}

/** Lay frames out in a grid of fixed-size cells. null = empty cell. */
export async function assembleGrid(
  rows: (Buffer | null)[][],
  cell: { width: number; height: number }
): Promise<{ png: Buffer; columns: number; rows: number }> {
  const columns = Math.max(1, ...rows.map(r => r.length));
  const sheet = blank(columns * cell.width, Math.max(1, rows.length) * cell.height);
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < rows[r].length; c++) {
      const buf = rows[r][c];
      if (!buf) continue;
      const frame = await decode(buf);
      if (frame.width !== cell.width || frame.height !== cell.height) {
        throw new Error(
          `Frame at row ${r}, column ${c} is ${frame.width}×${frame.height}; expected ${cell.width}×${cell.height}. Run normalise_frames first.`
        );
      }
      blit(frame, sheet, c * cell.width, r * cell.height, 255);
    }
  }
  return { png: await encode(sheet), columns, rows: rows.length };
}

function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, ch => `&#${ch.charCodeAt(0)};`);
}

export type ContactRow = {
  label: string;
  /** second, quieter line under the label */
  note?: string;
  frames: Buffer[];
  /** per-frame captions (default: frame numbers) */
  captions?: string[];
};

/**
 * A review image: one labelled row per animation/direction, frames scaled up
 * over a checkerboard (nearest-neighbour, or smoothly for painted styles),
 * pivot and baseline drawn in.
 */
export async function contactSheet(
  rows: ContactRow[],
  opts: {
    pivot?: { x: number; y: number };
    baselineY?: number;
    /** Max output width in px; scale is chosen to fit */
    maxWidth?: number;
    title?: string;
    /** scale up smoothly instead of with hard pixel edges (painted / 3D styles) */
    smooth?: boolean;
  } = {}
): Promise<Buffer> {
  const decoded = await Promise.all(rows.map(r => Promise.all(r.frames.map(f => decode(f)))));
  const cellW = Math.max(1, ...decoded.flat().map(f => f.width));
  const cellH = Math.max(1, ...decoded.flat().map(f => f.height));
  const maxFrames = Math.max(1, ...rows.map(r => r.frames.length));
  const labelW = 150;
  const gap = 8;
  const titleH = opts.title ? 28 : 0;
  const maxWidth = opts.maxWidth ?? 1400;
  const scale = Math.max(
    1,
    Math.min(8, Math.floor((maxWidth - labelW - gap) / (maxFrames * (cellW + 2))))
  );
  const cw = cellW * scale;
  const ch = cellH * scale;
  const width = labelW + maxFrames * (cw + gap) + gap;
  const height = titleH + rows.length * (ch + gap + 16) + gap;

  // checkerboard background per cell, white page
  const composites: OverlayOptions[] = [];
  const tile = 8;
  const checker = Buffer.alloc(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const v = (Math.floor(x / tile) + Math.floor(y / tile)) % 2 ? 205 : 235;
      const i = (y * cw + x) * 4;
      checker[i] = checker[i + 1] = checker[i + 2] = v;
      checker[i + 3] = 255;
    }
  }
  const checkerPng = await sharp(checker, { raw: { width: cw, height: ch, channels: 4 } }).png().toBuffer();

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`;
  if (opts.title) {
    svg += `<text x="${gap}" y="19" font-family="sans-serif" font-size="15" font-weight="bold" fill="#222">${escapeXml(opts.title)}</text>`;
  }

  for (let r = 0; r < rows.length; r++) {
    const y0 = titleH + gap + r * (ch + gap + 16);
    svg += `<text x="${gap}" y="${y0 + 14}" font-family="sans-serif" font-size="13" fill="#222">${escapeXml(rows[r].label)}</text>`;
    svg += `<text x="${gap}" y="${y0 + 30}" font-family="sans-serif" font-size="11" fill="#666">${escapeXml(rows[r].note ?? `${rows[r].frames.length} frame(s)`)}</text>`;
    for (let c = 0; c < decoded[r].length; c++) {
      const x0 = labelW + c * (cw + gap);
      const frame = decoded[r][c];
      const scaled = await sharp(frame.data, {
        raw: { width: frame.width, height: frame.height, channels: 4 },
      })
        .resize(frame.width * scale, frame.height * scale, { kernel: opts.smooth ? 'lanczos3' : 'nearest' })
        .png()
        .toBuffer();
      composites.push({ input: checkerPng, left: x0, top: y0 });
      composites.push({ input: scaled, left: x0, top: y0 });
      svg += `<text x="${x0 + 2}" y="${y0 + ch + 12}" font-family="sans-serif" font-size="10" fill="#888">${escapeXml(rows[r].captions?.[c] ?? String(c + 1))}</text>`;
      if (opts.baselineY !== undefined) {
        const by = y0 + (opts.baselineY + 1) * scale;
        svg += `<line x1="${x0}" y1="${by}" x2="${x0 + cw}" y2="${by}" stroke="#e5484d" stroke-width="1" stroke-opacity="0.8"/>`;
      }
      if (opts.pivot) {
        const px = x0 + (opts.pivot.x + 0.5) * scale;
        const py = y0 + (opts.pivot.y + 0.5) * scale;
        svg += `<line x1="${px - 5}" y1="${py}" x2="${px + 5}" y2="${py}" stroke="#0090ff" stroke-width="1.5"/>`;
        svg += `<line x1="${px}" y1="${py - 5}" x2="${px}" y2="${py + 5}" stroke="#0090ff" stroke-width="1.5"/>`;
      }
    }
  }
  svg += '</svg>';
  composites.push({ input: Buffer.from(svg), left: 0, top: 0 });

  return sharp({
    create: { width, height, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
  })
    .composite(composites)
    .png()
    .toBuffer();
}
