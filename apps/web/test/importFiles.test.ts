import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { docxText, unzipText, wordXmlText, ZipError } from '../src/import/docx';
import { pdfPages, PdfError } from '../src/import/pdf';
import { parseRateCon } from '../src/import/rateCon';
import { MAX_TEXT, readText } from '../src/import/read';
import { DOCS, score } from './fixtures/rateCons';

const NOW = Date.UTC(2026, 11, 20, 18);
const file = (n: string) => new Uint8Array(readFileSync(new URL(`./fixtures/files/${n}`, import.meta.url)));
const want = (id: string) => DOCS.find((d) => d.id === id)!.want;
const bad = (r: ReturnType<typeof parseRateCon>, id: string) => score(r, want(id)).filter(([, ok]) => !ok).map(([f]) => f);

describe('text PDF', () => {
  for (const id of ['single', 'columns', 'false-rates']) {
    it(`reads ${id}.pdf by position`, async () => {
      const { pages, close } = await pdfPages(pdfjs, file(`${id}.pdf`), { maxPages: 10 });
      const r = parseRateCon(pages.flatMap((p) => p.lines), NOW);
      await close();
      expect(bad(r, id)).toEqual([]);
      expect(r.stops[0].address!.at).toBeDefined(); // where it was read, for the highlight
    });
  }
  it('a page with almost no text is a scan', async () => {
    const { pages, close } = await pdfPages(pdfjs, file('false-rates-scan.pdf'), { maxPages: 10 });
    await close();
    expect(pages[0].chars).toBeLessThan(25);
  });
  it('too many pages and broken files give a clear reason', async () => {
    await expect(pdfPages(pdfjs, file('single.pdf'), { maxPages: 0 })).rejects.toMatchObject({ code: 'tooManyPages' });
    await expect(pdfPages(pdfjs, new TextEncoder().encode('%PDF-1.4 broken'), { maxPages: 10 })).rejects.toBeInstanceOf(PdfError);
  });
});

describe('DOCX', () => {
  for (const id of ['single', 'false-rates']) {
    it(`reads ${id}.docx`, async () => {
      const r = parseRateCon(await docxText(file(`${id}.docx`)), NOW);
      expect(bad(r, id)).toEqual([]);
    });
  }
  it('stops at the unpacked size limit (zip bombs)', async () => {
    await expect(unzipText(file('single.docx'), () => true, 100)).rejects.toBeInstanceOf(ZipError);
  });
  it('a broken file is refused', async () => {
    await expect(docxText(new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3]))).rejects.toBeInstanceOf(ZipError);
  });
});

describe('files made to hang the page', () => {
  const ms = (f: () => unknown) => { const a = performance.now(); f(); return performance.now() - a; };
  it('Word text: unfinished tags, endless spaces and rows take one pass (this took 15 s and more)', () => {
    expect(ms(() => wordXmlText('<w:p '.repeat(400_000)))).toBeLessThan(1500);
    expect(ms(() => wordXmlText(`<w:t>${' '.repeat(2_000_000)}x</w:t>`))).toBeLessThan(1500);
    expect(ms(() => wordXmlText('<w:tr><w:tc><w:p><w:t>a</w:t></w:p></w:tc></w:tr>'.repeat(50_000)))).toBeLessThan(1500);
  });
  it('Word text: cells, tabs, breaks and empty lines as before', () => {
    const p = (s: string) => `<w:p w:rsidR="1"><w:r><w:t xml:space="preserve">${s}</w:t></w:r></w:p>`;
    expect(wordXmlText(`${p('A &amp; B  ')}<w:tbl><w:tr><w:tc>${p('x')}</w:tc><w:tc>${p('y')}${p('z')}</w:tc></w:tr></w:tbl><w:p/><w:p></w:p><w:p></w:p><w:p></w:p><w:p><w:t>1</w:t><w:tab/><w:t>2</w:t><w:br/><w:t>3</w:t></w:p>`))
      .toBe('A & B\nx \ty z\n\n1\t2\n3');
  });
  it('one endless line and a too long text', () => {
    for (const s of ['a.', '555-', ' ', '\t']) expect(ms(() => parseRateCon(s.repeat(200_000) + 'x', NOW))).toBeLessThan(1500);
    expect(() => readText('x'.repeat(MAX_TEXT + 1))).toThrow('broken');
  });
});
