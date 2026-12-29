/**
 * Where the lists live: Upstash Redis over HTTPS (added to the project in Vercel, which sets the two variables),
 * or the memory of the local dev server. A list is deleted by the database itself a week after it was made.
 * Everything is encrypted before it leaves this server (AES-256-GCM, key made from AUTH_SECRET):
 * the database never holds readable text, names or load numbers.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const INDEX = 'lists:v1';
const key = (/** @type {string} */ id) => `list:v1:${id}`;

/** Save only if nobody saved in between (the version is still the one that was read). */
const PUT = `if (redis.call('HGET',KEYS[1],'r') or '0')~=ARGV[1] then return 0 end
redis.call('HSET',KEYS[1],'r',ARGV[2],'d',ARGV[3])
redis.call('PEXPIREAT',KEYS[1],ARGV[4])
redis.call('ZADD',KEYS[2],ARGV[4],ARGV[5])
return 1`;
const ALL = `redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',ARGV[1])
local o={}
for _,id in ipairs(redis.call('ZREVRANGE',KEYS[1],0,99)) do
local d=redis.call('HGET',ARGV[2]..id,'d')
if d then o[#o+1]=id o[#o+1]=d end end
return o`;

export function storeEnv(/** @type {Record<string, string|undefined>} */ env) {
  const url = String(env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
  const token = String(env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || '');
  return /^https:\/\/[\w.-]+$/.test(url) && token ? { url, token } : null;
}

export function sealer(/** @type {string} */ secret) {
  const k = Buffer.from(hkdfSync('sha256', secret, 'hos-eta', 'lists-v1', 32));
  const box = {
    lockBytes(/** @type {string} */ id, /** @type {Buffer} */ v) {
      const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', k, iv).setAAD(Buffer.from(id));
      const body = Buffer.concat([c.update(v), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
    },
    /** null = not ours, damaged, or AUTH_SECRET has changed since */
    openBytes(/** @type {string} */ id, /** @type {unknown} */ s) {
      try {
        const b = Buffer.from(String(s), 'base64'), d = createDecipheriv('aes-256-gcm', k, b.subarray(0, 12)).setAAD(Buffer.from(id)).setAuthTag(b.subarray(12, 28));
        return Buffer.concat([d.update(b.subarray(28)), d.final()]);
      } catch { return null; }
    },
    lock: (/** @type {string} */ id, /** @type {unknown} */ v) => box.lockBytes(id, Buffer.from(JSON.stringify(v))),
    open(/** @type {string} */ id, /** @type {unknown} */ s) {
      const b = box.openBytes(id, s);
      try { return b && JSON.parse(b.toString('utf8')); } catch { return null; }
    },
  };
  return box;
}

/**
 * Upstash Redis over HTTPS: `run` one command, `multi` several at once (all or none are seen by others).
 * https://upstash.com/docs/redis/features/restapi
 */
export function upstash(/** @type {{ url: string, token: string }} */ at, fetchImpl = fetch) {
  const post = async (/** @type {string} */ path, /** @type {unknown} */ body) => {
    const r = await fetchImpl(at.url + path, {
      method: 'POST', headers: { authorization: `Bearer ${at.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error('store');
    return r.json();
  };
  const result = (/** @type {any} */ j) => { if (!j || j.error) throw new Error('store'); return j.result; };
  return {
    run: async (/** @type {(string|number)[]} */ cmd) => result(await post('', cmd)),
    async multi(/** @type {(string|number)[][]} */ cmds) {
      const j = await post('/multi-exec', cmds);
      if (!Array.isArray(j) || j.length !== cmds.length) throw new Error('store');
      return j.map(result);
    },
  };
}

/** @param {{ url: string, token: string }} at @param {string} secret @param {typeof fetch} fetchImpl */
export function redisStore(at, secret, fetchImpl = fetch) {
  const box = sealer(secret), { run } = upstash(at, fetchImpl);
  return {
    async get(/** @type {string} */ id) {
      const [, d] = (await run(['HMGET', key(id), 'r', 'd'])) ?? [];
      return d ? box.open(id, d) : null;
    },
    async put(/** @type {any} */ list, /** @type {number} */ was, /** @type {number} */ until) {
      return (await run(['EVAL', PUT, 2, key(list.id), INDEX, was, list.rev, box.lock(list.id, list), until, list.id])) === 1;
    },
    async del(/** @type {string} */ id) { await run(['EVAL', "redis.call('ZREM',KEYS[2],ARGV[1]) return redis.call('DEL',KEYS[1])", 2, key(id), INDEX, id]); },
    async all(/** @type {number} */ now) {
      const o = (await run(['EVAL', ALL, 1, INDEX, now, 'list:v1:'])) ?? [];
      const out = [];
      for (let i = 0; i < o.length; i += 2) { const l = box.open(o[i], o[i + 1]); if (l) out.push(l); }
      return out;
    },
  };
}

/** The local dev server and the tests: gone when the server stops. */
export function memoryStore() {
  /** @type {Map<string, { list: any, until: number }>} */
  const m = new Map();
  const live = (/** @type {number} */ now) => { for (const [k, v] of m) if (v.until <= now) m.delete(k); };
  return {
    async get(/** @type {string} */ id, now = Date.now()) { live(now); return structuredClone(m.get(id)?.list ?? null); },
    async put(/** @type {any} */ list, /** @type {number} */ was, /** @type {number} */ until) {
      if ((m.get(list.id)?.list.rev ?? 0) !== was) return false;
      m.set(list.id, { list: structuredClone(list), until });
      return true;
    },
    async del(/** @type {string} */ id) { m.delete(id); },
    async all(/** @type {number} */ now) { live(now); return [...m.values()].map((v) => structuredClone(v.list)).sort((a, b) => b.at - a.at); },
  };
}
