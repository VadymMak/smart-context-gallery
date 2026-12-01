/**
 * RFC 5987 Content-Disposition. Header values must be Latin-1, so a
 * non-ASCII filename needs an ASCII fallback plus a percent-encoded
 * UTF-8 filename*. Every modern browser prefers filename*.
 */
export function contentDisposition(filename: string, download: boolean): string {
  const type = download ? 'attachment' : 'inline';
  const ascii = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * Header values are Latin-1. An object key can hold any Unicode, so an ETag
 * is derived from a hash of it rather than the key itself. FNV-1a keeps this
 * module runtime-agnostic — no node:crypto, no async.
 */
export function etagFor(key: string, length: number): string {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `"${(h >>> 0).toString(36)}-${length.toString(36)}"`;
}

/**
 * Builds a header record for image responses. Every value is ASCII by
 * construction so the route never touches ETag or Content-Disposition
 * directly.
 */
export function imageHeaders(opts: {
  contentType: string;
  key: string;
  length: number;
  etag?: string;
  filename?: string;
  maxAge?: number;
}): Record<string, string> {
  const age = opts.maxAge ?? 604800;
  const headers: Record<string, string> = {
    'Content-Type': opts.contentType,
    'Cache-Control': `public, max-age=${age}, stale-while-revalidate=86400`,
    'Vary': 'Accept',
  };
  if (opts.etag) {
    headers['ETag'] = opts.etag;
  } else {
    headers['ETag'] = etagFor(opts.key, opts.length);
  }
  if (opts.filename) {
    headers['Content-Disposition'] = contentDisposition(opts.filename, true);
  }
  return headers;
}
