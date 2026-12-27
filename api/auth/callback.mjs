/** /api/auth/callback (see api/_lib/auth.mjs). */
import { callback } from '../_lib/auth.mjs';

export default function handler(/** @type {any} */ req, /** @type {any} */ res) {
  return callback(req, res);
}
