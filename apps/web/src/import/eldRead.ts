/**
 * One ELD screenshot, read twice at the same time: by the AI (through our own server) and by the text reader in
 * this browser. Without AI (signed out, over the limit, no answer) the second one is enough. Nothing is kept.
 */
import { AiError, aiEld, type AiCode, type AiEldDriver } from './ai';
import { ELD_KEYS, ELD_MAX, mergeEld, parseDuration, readEld, sameDriver, textWords, type EldDriver, type EldKey, type EldResult } from './eld';

export interface EldChoice { name: string; result: EldResult }
export interface EldReading { drivers: EldChoice[]; /** why the AI did not help; null: it answered */ ai: AiCode | null }
export class EldError extends Error { constructor(public code: 'none' | 'broken' | 'tooBig') { super(code); } }

/** Bigger pictures than this are not a screenshot of a few clocks. */
export const MAX_SHOT = 20 * 1024 * 1024;

/** The AI's copy of the screen → minutes, by the same rules as the text read here; an impossible time is dropped. */
export function fromAi(list: AiEldDriver[]): EldDriver[] {
  return list.map((d) => {
    const clock = (k: EldKey) => { const m = parseDuration(d[k]); return m !== null && m <= ELD_MAX[k] ? m : null; };
    const status = d.status === 'sleeper' ? 'sleeper' as const : d.status === 'off_duty' ? 'off' as const : d.status === 'unknown' ? null : 'drive' as const;
    return { name: d.name, status, rest: status === 'sleeper' || status === 'off' ? parseDuration(d.statusTime) : null, drive: clock('drive'), shift: clock('shift'), cycle: clock('cycle') };
  }).filter((d) => ELD_KEYS.some((k) => d[k] !== null));
}

/** Both readings together. The AI says who is on the picture; the device's reading is laid over it, driver by driver. */
export function combine(ai: EldDriver[], dev: EldDriver[]): EldChoice[] {
  const lead = ai.length ? ai : dev;
  return lead.map((d) => ({
    name: d.name,
    result: ai.length ? mergeEld(d, sameDriver(d, dev, ai.length === 1)) : mergeEld(null, d),
  }));
}

async function onDevice(picture: Blob, signal: AbortSignal): Promise<EldDriver[]> {
  const { preparedCanvas, readWords, startWorker } = await import('./ocr');
  const canvas = await preparedCanvas(picture, true);
  if (signal.aborted) return [];
  const worker = await startWorker(() => {});
  const stop = () => void worker.terminate();
  signal.addEventListener('abort', stop, { once: true });
  try {
    return signal.aborted ? [] : readEld(await readWords(worker, canvas));
  } finally {
    signal.removeEventListener('abort', stop);
    canvas.width = canvas.height = 0;
    await worker.terminate().catch(() => {});
  }
}

export async function readShot(picture: Blob, signal: AbortSignal): Promise<EldReading> {
  if (picture.size > MAX_SHOT) throw new EldError('tooBig');
  // a broken file is told at once, before anything is started or sent
  await createImageBitmap(picture).then((b) => b.close(), () => { throw new EldError('broken'); });
  let code: AiCode | null = null;
  const [ai, dev] = await Promise.all([
    aiEld(picture, signal).then(fromAi, (e) => { code = e instanceof AiError ? e.code : 'fail'; return [] as EldDriver[]; }),
    onDevice(picture, signal).catch(() => [] as EldDriver[]),
  ]);
  const drivers = combine(ai, dev);
  if (!drivers.length) throw new EldError('none');
  return { drivers, ai: code };
}

/** Hours copied as text: read here, nothing is sent. */
export function readCopied(text: string): EldReading {
  const drivers = combine([], readEld(textWords(text)));
  if (!drivers.length) throw new EldError('none');
  return { drivers, ai: null };
}
