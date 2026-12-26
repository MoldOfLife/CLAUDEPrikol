/** /api/auth/me (see api/_lib/auth.mjs). */
import { me } from '../_lib/auth.mjs';

export default function handler(/** @type {any} */ req, /** @type {any} */ res) {
  return me(req, res);
}
