/**
 * Where the posts edited on the site and their pictures live: the database of the lists (see liststore), sealed the same way.
 * One field per post, so edits of two posts never wipe each other. `rev` is only compared, never counted: another one = something changed.
 * Posts stay until they are deleted. A picture that is in no post goes away by itself: a draft that was never saved,
 * or a post that was deleted and may still be brought back.
 */
import { randomBytes } from 'node:crypto';
import { sealer, upstash } from './liststore.mjs';

const FEED = 'news:v1', REV = 'rev', LOOSE_MS = 7 * 86_400_000;
const picKey = (/** @type {string} */ id) => `newspic:v1:${id}`, seal = (/** @type {string} */ id) => `news:${id}`;
const newRev = () => randomBytes(9).toString('base64url');

/** @typedef {{ rev: string, posts: Record<string, any> }} Feed */

/** @param {{ url: string, token: string }} at @param {string} secret @param {typeof fetch} fetchImpl */
export function redisNews(at, secret, fetchImpl = fetch) {
  const box = sealer(secret), { run, multi } = upstash(at, fetchImpl);
  /** @returns {Feed} */
  const read = (/** @type {any} */ all) => {
    const flat = Array.isArray(all) ? all : Object.entries(all ?? {}).flat();
    /** @type {Feed} */
    const out = { rev: '', posts: {} };
    for (let i = 0; i < flat.length; i += 2) {
      if (flat[i] === REV) out.rev = String(flat[i + 1]);
      else { const v = box.open(seal(flat[i]), flat[i + 1]); if (v) out.posts[flat[i]] = v; }
    }
    return out;
  };
  return {
    rev: async () => String((await run(['HGET', FEED, REV])) ?? ''),
    all: async () => read(await run(['HGETALL', FEED])),
    /** null = forget what is written about this post; `keep` and `loose`: pictures that are in the post now and no more */
    async set(/** @type {string} */ id, /** @type {any} */ post, /** @type {string[]} */ keep, /** @type {string[]} */ loose) {
      const done = await multi([
        post ? ['HSET', FEED, id, box.lock(seal(id), post)] : ['HDEL', FEED, id],
        ['HSET', FEED, REV, newRev()],
        ...keep.map((p) => ['PERSIST', picKey(p)]),
        ...loose.map((p) => ['PEXPIRE', picKey(p), LOOSE_MS]),
        ['HGETALL', FEED],
      ]);
      return read(done.at(-1));
    },
    addPic: async (/** @type {string} */ id, /** @type {Buffer} */ bytes) => { await run(['SET', picKey(id), box.lockBytes(seal(id), bytes), 'PX', LOOSE_MS]); },
    pic: async (/** @type {string} */ id) => box.openBytes(seal(id), await run(['GET', picKey(id)])),
    /** are all of them still there? */
    has: async (/** @type {string[]} */ ids) => !ids.length || (await run(['EXISTS', ...ids.map(picKey)])) === ids.length,
  };
}

/** The local dev server and the tests: gone when the server stops. */
export function memoryNews() {
  /** @type {Feed} */
  const feed = { rev: '', posts: {} };
  /** @type {Map<string, Buffer>} */
  const pics = new Map();
  return {
    rev: async () => feed.rev,
    all: async () => structuredClone(feed),
    async set(/** @type {string} */ id, /** @type {any} */ post, /** @type {string[]} */ _keep, /** @type {string[]} */ _loose) {
      if (post) feed.posts[id] = structuredClone(post); else delete feed.posts[id];
      feed.rev = newRev();
      return structuredClone(feed);
    },
    addPic: async (/** @type {string} */ id, /** @type {Buffer} */ bytes) => { pics.set(id, bytes); },
    pic: async (/** @type {string} */ id) => pics.get(id) ?? null,
    has: async (/** @type {string[]} */ ids) => ids.every((x) => pics.has(x)),
  };
}
