/** Raster images sharp can decode directly. */
export const IMAGE_EXTS = new Set([
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'heic', 'heif', 'hif',
]);

/** Vector — passed through, never resized by sharp. */
export const VECTOR_EXTS = new Set(['svg']);

/** Camera RAW — needs embedded-preview extraction via raw-thumb.ts. */
export const RAW_EXTS = new Set([
  'cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'rw2', 'orf', 'pef',
]);

export const RAW_EXT_RE = /\.(cr2|cr3|nef|arw|dng|raf|rw2|orf|pef)$/i;

export function extOf(filename: string): string {
  return filename.toLowerCase().split('.').pop() ?? '';
}

export function isImage(filename: string): boolean {
  return IMAGE_EXTS.has(extOf(filename));
}

export function isRaw(filename: string): boolean {
  return RAW_EXTS.has(extOf(filename));
}
