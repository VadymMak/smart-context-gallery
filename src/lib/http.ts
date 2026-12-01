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
