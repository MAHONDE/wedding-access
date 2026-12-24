/**
 * Content-Disposition header for a file download.
 *
 * Node refuses header values containing characters outside Latin-1 (for example the
 * typographic apostrophe ’ typed on iPhone keyboards, Œ, or emoji) and the request then
 * fails with a 500. The plain `filename` therefore gets an ASCII fallback, and the real
 * name travels in `filename*` (RFC 6266 / RFC 5987), which browsers prefer.
 */
export function attachmentDisposition(fileName: string): string {
  const ascii = fileName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')   // é -> e, ô -> o
    .replace(/[^\x20-\x7e]/gu, '_')    // anything else outside printable ASCII
    .replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(fileName)
    .replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
