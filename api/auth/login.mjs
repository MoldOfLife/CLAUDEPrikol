/** /api/auth/login (see api/_lib/auth.mjs). */
import { login } from '../_lib/auth.mjs';

export default function handler(/** @type {any} */ req, /** @type {any} */ res) {
  return login(req, res);
}
