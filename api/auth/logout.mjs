/** /api/auth/logout (see api/_lib/auth.mjs). */
import { logout } from '../_lib/auth.mjs';

export default function handler(/** @type {any} */ req, /** @type {any} */ res) {
  return logout(req, res);
}
