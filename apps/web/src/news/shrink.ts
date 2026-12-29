import { NewsError } from './feed';
import { LIMITS } from './posts';

/**
 * A picture for a post: at most 1400 px, webp (jpeg where the browser cannot make webp), light enough for everybody.
 * It is drawn anew, so what a phone writes into the file (the place, the model, the time) stays on this computer.
 */
export async function shrink(file: Blob): Promise<{ blob: Blob; data: string; w: number; h: number }> {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => { throw new NewsError('pic'); });
  try {
    for (const [side, quality] of [[1400, 0.86], [1400, 0.7], [1000, 0.7], [700, 0.6]]) {
      const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      const w = c.width = Math.max(1, Math.round(bmp.width * k)), h = c.height = Math.max(1, Math.round(bmp.height * k));
      const g = c.getContext('2d');
      if (!g) break;
      g.imageSmoothingQuality = 'high';
      g.drawImage(bmp, 0, 0, w, h);
      const as = (type: string) => new Promise<Blob | null>((ok) => c.toBlob(ok, type, quality));
      let blob = await as('image/webp');
      if (blob?.type !== 'image/webp') blob = await as('image/jpeg');
      if (blob && blob.size <= LIMITS.bytes) return { blob, data: await base64(blob), w, h };
    }
  } finally { bmp.close(); }
  throw new NewsError('size');
}

const base64 = (b: Blob) => new Promise<string>((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1]);
  r.onerror = () => no(new NewsError('pic'));
  r.readAsDataURL(b);
});
