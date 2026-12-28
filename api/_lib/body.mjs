/**
 * The JSON body of a request, at most `max` bytes: by the header first, then by what really arrived.
 * Vercel parses JSON itself; if such a request came without a length, the parsed body is measured.
 * Throws Error('big') when it is too long, any other error when it is not JSON.
 */
export async function readJson(/** @type {any} */ req, /** @type {number} */ max) {
  const said = Number(req.headers?.['content-length'] ?? NaN);
  if (said > max) throw new Error('big');
  const b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) {
    if (!(said >= 0) && Buffer.byteLength(JSON.stringify(b)) > max) throw new Error('big');
    return b;
  }
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > max) throw new Error('big');
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8') || 'null');
}
