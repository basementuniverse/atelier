/**
 * Helpers for pulling images out of loosely-typed provider JSON.
 * Providers return images as { type: 'base64', base64, format }, bare base64
 * strings, data URLs or plain URLs; we accept all of them.
 */

export type FoundImage = {
  /** JSON path where it was found, e.g. "images.south" or "frames[3]" */
  path: string;
  /** last object key on the path (useful for keyed-by-direction results) */
  key?: string;
  base64?: string;
  url?: string;
};

const PNG_B64_PREFIX = 'iVBORw0KGgo';

function looksLikeBase64Image(s: string): boolean {
  return s.startsWith(PNG_B64_PREFIX) || s.startsWith('data:image/') || s.startsWith('/9j/');
}

/** Walk any JSON value and collect image-like leaves in document order. */
export function collectImages(value: unknown, path = '', key?: string): FoundImage[] {
  if (value == null) return [];
  if (typeof value === 'string') {
    if (looksLikeBase64Image(value)) return [{ path, key, base64: value }];
    if (/^https?:\/\/\S+\.(png|webp|jpg|jpeg|gif)(\?|$)/i.test(value)) return [{ path, key, url: value }];
    return [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((v, i) => collectImages(v, `${path}[${i}]`, key));
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.base64 === 'string' && obj.base64.length > 0) {
      return [{ path, key, base64: obj.base64 }];
    }
    if (
      typeof obj.url === 'string' &&
      /\.(png|webp|jpg|jpeg|gif)(\?|$)/i.test(obj.url)
    ) {
      return [{ path, key, url: obj.url }];
    }
    return Object.entries(obj).flatMap(([k, v]) =>
      collectImages(v, path ? `${path}.${k}` : k, k)
    );
  }
  return [];
}

export function decodeBase64Image(s: string): Buffer {
  const comma = s.indexOf(',');
  const raw = s.startsWith('data:') && comma >= 0 ? s.slice(comma + 1) : s;
  return Buffer.from(raw, 'base64');
}

export async function materialise(img: FoundImage, fetchImpl: typeof fetch = fetch): Promise<Buffer> {
  if (img.base64) return decodeBase64Image(img.base64);
  if (img.url) {
    const res = await fetchImpl(img.url);
    if (!res.ok) throw new Error(`Failed to download ${img.url}: HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  throw new Error(`No image data at ${img.path}`);
}

/** Find the first string value for any of the given keys, searching depth-first. */
export function findString(value: unknown, keys: string[]): string | undefined {
  if (value == null || typeof value !== 'object') return undefined;
  if (Array.isArray(value)) {
    for (const v of value) {
      const r = findString(v, keys);
      if (r) return r;
    }
    return undefined;
  }
  const obj = value as Record<string, unknown>;
  for (const k of keys) {
    if (typeof obj[k] === 'string' && obj[k]) return obj[k] as string;
  }
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object' && !('base64' in (v as object))) {
      const r = findString(v, keys);
      if (r) return r;
    }
  }
  return undefined;
}

/** Strip image payloads so a response can be logged or shown compactly. */
export function redactImages(value: unknown): unknown {
  if (typeof value === 'string') {
    return looksLikeBase64Image(value) || value.length > 2000 ? `<${value.length} chars>` : value;
  }
  if (Array.isArray(value)) return value.map(redactImages);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        k === 'base64' && typeof v === 'string' ? `<${v.length} chars>` : redactImages(v),
      ])
    );
  }
  return value;
}
