import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import { compressImage, decodeBitmap, isImageFile, outputExtension } from '../src/tools/image/engine';
import {
  analyzeJpeg,
  cleanFile,
  stripGif,
  stripJpeg,
  stripPng,
  stripWebp,
} from '../src/tools/metadata/engine';
import { formatBytes, safeFileName } from '../src/lib/format';
import { makeZip } from '../src/lib/zip';

afterEach(() => {
  vi.unstubAllGlobals();
});

/* ---------- builders for minimal valid containers ---------- */

const enc = (text: string) => [...new TextEncoder().encode(text)];

function jpegSegment(marker: number, payload: number[]): number[] {
  const len = payload.length + 2;
  return [0xff, marker, (len >> 8) & 0xff, len & 0xff, ...payload];
}
const JPEG_SOS = [0xff, 0xda, 0x00, 0x02, 0x11, 0x22, 0xff, 0xd9];
function jpegWith(segments: number[][]): Uint8Array {
  return new Uint8Array([0xff, 0xd8, ...segments.flat(), ...JPEG_SOS]);
}

function pngChunk(type: string, data: number[] = []): number[] {
  const len = data.length;
  return [
    (len >>> 24) & 0xff, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff,
    ...enc(type), ...data, 0, 0, 0, 0,
  ];
}
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
function pngWith(chunks: number[][]): Uint8Array {
  return new Uint8Array([...PNG_SIG, ...chunks.flat()]);
}
const PNG_IHDR = pngChunk('IHDR', new Array(13).fill(0));
const PNG_IDAT = pngChunk('IDAT', [0]);
const PNG_IEND = pngChunk('IEND');

function webpChunk(fourCC: string, data: number[]): number[] {
  const size = data.length;
  const pad = size % 2 ? [0] : [];
  return [...enc(fourCC), size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff, (size >>> 24) & 0xff, ...data, ...pad];
}
function webpWith(chunks: number[][]): Uint8Array {
  const body = [...enc('WEBP'), ...chunks.flat()];
  const size = body.length;
  return new Uint8Array([...enc('RIFF'), size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff, (size >>> 24) & 0xff, ...body]);
}

const GIF_HEADER = [...enc('GIF89a'), 1, 0, 1, 0, 0, 0, 0];
const GIF_IMAGE = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 1, 0x44, 0];
const GIF_COMMENT = [0x21, 0xfe, 2, ...enc('hi'), 0];

/* ---------- canvas MIME mismatch + orientation ---------- */

describe('canvas output mime', () => {
  it('records the blob type the browser actually produced, not the requested mime', async () => {
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ clearRect() {}, fillRect() {}, drawImage() {}, imageSmoothingEnabled: false, imageSmoothingQuality: 'low' }),
      // Older Safari silently returns PNG when WebP encoding is requested.
      toBlob: (callback: BlobCallback) => callback(new Blob([new Uint8Array(20)], { type: 'image/png' })),
    };
    vi.stubGlobal('document', { createElement: () => canvas });
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }));

    const source = new File([new Uint8Array([1, 2])], 'photo.jpg', { type: 'image/jpeg' });
    const result = await compressImage(source, { quality: 80, format: 'webp', maxWidth: 0, maxHeight: 0 });

    expect(result.mime).toBe('image/png');
    expect(outputExtension(result.mime)).toBe('png');
  });

  it('decodes with EXIF orientation applied, with a guarded fallback', async () => {
    const calls: unknown[][] = [];
    vi.stubGlobal('createImageBitmap', async (...args: unknown[]) => {
      calls.push(args);
      return { width: 1, height: 1, close() {} };
    });
    const file = new File([new Uint8Array([1])], 'a.jpg', { type: 'image/jpeg' });
    await decodeBitmap(file);
    expect(calls[0][1]).toEqual({ imageOrientation: 'from-image' });

    let attempts = 0;
    vi.stubGlobal('createImageBitmap', async (...args: unknown[]) => {
      attempts++;
      if (args.length > 1) throw new TypeError('options not supported');
      return { width: 1, height: 1, close() {} };
    });
    await decodeBitmap(file);
    expect(attempts).toBe(2);
  });

  it('does not accept a file literally named ".png" on extension alone', () => {
    expect(isImageFile(new File([], '.png', { type: '' }))).toBe(false);
    expect(isImageFile(new File([], 'a.png', { type: '' }))).toBe(true);
  });
});

/* ---------- JPEG color segments + honest keptOriginal ---------- */

describe('JPEG metadata cleaning', () => {
  const jpeg = jpegWith([
    jpegSegment(0xe0, enc('JFIF\0')),
    jpegSegment(0xe1, enc('Exif\0\0gps-data')),
    jpegSegment(0xe1, enc('http://ns.adobe.com/xap/1.0/\0xmp')),
    jpegSegment(0xe2, enc('ICC_PROFILE\0profile')),
    jpegSegment(0xed, enc('Photoshop 3.0\0iptc')),
    jpegSegment(0xee, enc('Adobe\0transform')),
    jpegSegment(0xec, enc('ducky')),
    jpegSegment(0xfe, enc('a comment')),
  ]);

  it('keeps APP0/ICC/APP14 and drops EXIF/XMP/IPTC/COM/other APPn', () => {
    const cleaned = new TextDecoder('latin1').decode(stripJpeg(jpeg));
    expect(cleaned).toContain('JFIF');
    expect(cleaned).toContain('ICC_PROFILE');
    expect(cleaned).toContain('Adobe');
    expect(cleaned).not.toContain('Exif');
    expect(cleaned).not.toContain('xap');
    expect(cleaned).not.toContain('iptc');
    expect(cleaned).not.toContain('ducky');
    expect(cleaned).not.toContain('a comment');
  });

  it('analyzer only reports segments the cleaner actually removes', () => {
    const labels = analyzeJpeg(jpeg).map((f) => f.label);
    expect(labels).toContain('EXIF (دوربین، تاریخ، GPS)');
    expect(labels).toContain('XMP');
    expect(labels).toContain('IPTC / فتوشاپ');
    expect(labels).toContain('توضیحات (Comment)');
    expect(labels.join(' ')).not.toContain('ICC');
    expect(labels.join(' ')).not.toContain('APP14');
    expect(labels.join(' ')).not.toContain('APP0');
  });

  it('reports keptOriginal with no removals when nothing removable exists', async () => {
    const clean = jpegWith([jpegSegment(0xe0, enc('JFIF\0')), jpegSegment(0xe2, enc('ICC_PROFILE\0p'))]);
    const result = await cleanFile(new File([clean as BlobPart], 'a.jpg', { type: 'image/jpeg' }));
    expect(result.keptOriginal).toBe(true);
    expect(result.removed).toEqual([]);
    expect(result.blob.size).toBe(clean.length);
  });

  it('reports removals honestly when metadata is stripped', async () => {
    const result = await cleanFile(new File([jpeg as BlobPart], 'a.jpg', { type: 'image/jpeg' }));
    expect(result.keptOriginal).toBe(false);
    expect(result.removed.map((f) => f.label)).toContain('EXIF (دوربین، تاریخ، GPS)');
    expect(result.blob.size).toBeLessThan(jpeg.length);
  });
});

describe('committed fixtures', () => {
  it('gps.jpg is synthetic (zero GPS) and its EXIF is removed by the cleaner', async () => {
    const bytes = new Uint8Array(await readFile(new URL('../.tmp-test/gps.jpg', import.meta.url)));
    expect(new TextDecoder('latin1').decode(bytes)).toContain('Synthetic test fixture');
    const result = await cleanFile(new File([bytes as BlobPart], 'gps.jpg', { type: 'image/jpeg' }));
    expect(result.keptOriginal).toBe(false);
    expect(result.removed.map((f) => f.label)).toContain('EXIF (دوربین، تاریخ، GPS)');
    const cleaned = new TextDecoder('latin1').decode(new Uint8Array(await result.blob.arrayBuffer()));
    expect(cleaned).not.toContain('Exif');
  });

  it('strips a real progressive JPEG fixture without rejecting it', async () => {
    const bytes = new Uint8Array(await readFile(new URL('../.tmp-test/photo.jpg', import.meta.url)));
    const cleaned = stripJpeg(bytes);
    expect(cleaned.length).toBeLessThan(bytes.length);
    expect(new TextDecoder('latin1').decode(cleaned)).not.toContain('Exif');
  });
});

/* ---------- corrupt / truncated inputs ---------- */

describe('corrupt inputs are rejected instead of emitted broken', () => {
  it('PNG: bad signature, truncated chunk and missing IEND throw', () => {
    expect(() => stripPng(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow(/PNG/);
    const truncated = pngWith([PNG_IHDR, pngChunk('tEXt', [1, 2, 3]).slice(0, 10)]);
    expect(() => stripPng(truncated)).toThrow(/خراب/);
    expect(() => stripPng(pngWith([PNG_IHDR, PNG_IDAT]))).toThrow(/خراب/);
    expect(() => stripPng(pngWith([PNG_IHDR, PNG_IEND]))).toThrow(/خراب/);
    // A valid PNG still cleans.
    const ok = stripPng(pngWith([PNG_IHDR, pngChunk('tEXt', enc('k=v')), PNG_IDAT, PNG_IEND]));
    expect(new TextDecoder('latin1').decode(ok)).not.toContain('tEXt');
  });

  it('GIF: bad signature, unknown block, truncated sub-block and missing trailer throw', () => {
    expect(() => stripGif(new Uint8Array(enc('NOTGIF....')))).toThrow(/GIF/);
    expect(() => stripGif(new Uint8Array([...GIF_HEADER, 0x99, ...GIF_IMAGE, 0x3b]))).toThrow(/خراب/);
    expect(() => stripGif(new Uint8Array([...GIF_HEADER, 0x21, 0xfe, 5, 65]))).toThrow(/خراب/);
    expect(() => stripGif(new Uint8Array([...GIF_HEADER, ...GIF_IMAGE]))).toThrow(/خراب/);
    const ok = stripGif(new Uint8Array([...GIF_HEADER, ...GIF_COMMENT, ...GIF_IMAGE, 0x3b]));
    expect(new TextDecoder('latin1').decode(ok)).not.toContain('hi');
    expect(ok[ok.length - 1]).toBe(0x3b);
  });

  it('WebP: bad signature, truncated chunk and missing image chunk throw', () => {
    expect(() => stripWebp(new Uint8Array(enc('RIFX....WEBP')))).toThrow(/WebP/);
    const truncated = webpWith([webpChunk('VP8L', [1, 2, 3, 4])]).slice(0, 18);
    expect(() => stripWebp(truncated)).toThrow(/خراب/);
    expect(() => stripWebp(webpWith([webpChunk('EXIF', [1, 2])]))).toThrow(/خراب/);
    const ok = stripWebp(webpWith([webpChunk('VP8L', [1, 2, 3, 4]), webpChunk('EXIF', [9, 9])]));
    expect(new TextDecoder('latin1').decode(ok)).not.toContain('EXIF');
  });

  it('JPEG: truncated segment and missing scan throw', () => {
    expect(() => stripJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x40, 1, 2]))).toThrow(/خراب/);
    expect(() => stripJpeg(jpegWith([]).slice(0, 2))).toThrow(/خراب/);
  });
});

/* ---------- ZIP names ---------- */

describe('zip entry names', () => {
  it('sanitizes names and makes them unique case-insensitively', async () => {
    const blob = await makeZip(
      [
        { name: 'Photo-ember.jpg', data: new Blob(['a']) },
        { name: 'photo-ember.jpg', data: new Blob(['b']) },
        { name: 'a/b:c?.jpg', data: new Blob(['c']) },
        { name: '', data: new Blob(['d']) },
        { name: '..', data: new Blob(['e']) },
      ],
      'ember-images',
    );
    const names = Object.keys(unzipSync(new Uint8Array(await blob.arrayBuffer())));
    expect(names).toEqual([
      'ember-images/Photo-ember.jpg',
      'ember-images/photo-ember-2.jpg',
      'ember-images/a-b-c-.jpg',
      'ember-images/file',
      'ember-images/file-2',
    ]);
    const lowered = names.map((n) => n.toLowerCase());
    expect(new Set(lowered).size).toBe(names.length);
  });
});

/* ---------- small format helpers ---------- */

describe('format helpers (small fixes)', () => {
  it('formats terabytes instead of thousands of gigabytes', () => {
    expect(formatBytes(2 * 1024 ** 4)).toBe('۲٫۰ TB');
    expect(formatBytes(3 * 1024 ** 5)).toBe('۳٫۰ PB');
  });

  it('safeFileName never returns an empty or dot-only name', () => {
    expect(safeFileName('')).toBe('file');
    expect(safeFileName('..')).toBe('file');
    expect(safeFileName('...')).toBe('file');
    expect(safeFileName('name. ')).toBe('name');
    expect(safeFileName('a/b:c  d?.png')).toBe('a-b-c d-.png');
  });
});

/* ---------- service worker ---------- */

describe('service worker caching', () => {
  async function loadSw(fetchImpl: (request: unknown) => Promise<Response>) {
    const code = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
    const handlers: Record<string, (event: never) => void> = {};
    const store = new Map<string, Response>();
    const deleted: string[] = [];
    const keyOf = (request: unknown) =>
      typeof request === 'string' ? request : (request as { url: string }).url;
    const cache = {
      addAll: async () => {},
      put: async (request: unknown, response: Response) => void store.set(keyOf(request), response),
      match: async (request: unknown) => store.get(keyOf(request)),
    };
    const caches = {
      open: async () => cache,
      match: async (request: unknown) => store.get(keyOf(request)),
      keys: async () => ['ember-v1', 'ember-v2'],
      delete: async (key: string) => void deleted.push(key),
    };
    const self = {
      addEventListener: (name: string, handler: (event: never) => void) => void (handlers[name] = handler),
      location: { origin: 'https://example.test' },
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    };
    new Function('self', 'caches', 'fetch', code)(self, caches, fetchImpl);
    const fire = (name: string, event: Record<string, unknown>) => {
      const waits: Promise<unknown>[] = [];
      let response: Promise<Response> | undefined;
      handlers[name]({
        waitUntil: (p: Promise<unknown>) => void waits.push(Promise.resolve(p)),
        respondWith: (p: Promise<Response>) => void (response = Promise.resolve(p)),
        ...event,
      } as never);
      return { waits, response };
    };
    return { store, deleted, fire };
  }

  it('only caches ok navigation responses as the offline shell', async () => {
    const broken = await loadSw(async () => new Response('error', { status: 500 }));
    const nav = { request: { method: 'GET', mode: 'navigate', url: 'https://example.test/' } };
    const first = broken.fire('fetch', nav);
    expect((await first.response!).status).toBe(500);
    await Promise.all(first.waits);
    expect(broken.store.has('./index.html')).toBe(false);

    const healthy = await loadSw(async () => new Response('shell', { status: 200 }));
    const second = healthy.fire('fetch', nav);
    await second.response;
    await Promise.all(second.waits);
    expect(await healthy.store.get('./index.html')!.text()).toBe('shell');
  });

  it('serves unhashed assets stale-while-revalidate and hashed assets cache-first', async () => {
    let fetches = 0;
    const sw = await loadSw(async () => {
      fetches++;
      return new Response('new', { status: 200 });
    });
    const favicon = { method: 'GET', mode: 'no-cors', url: 'https://example.test/favicon.svg' };
    sw.store.set(favicon.url, new Response('old', { status: 200 }));
    const stale = sw.fire('fetch', { request: favicon });
    expect(await (await stale.response!).text()).toBe('old');
    await Promise.all(stale.waits);
    expect(await sw.store.get(favicon.url)!.text()).toBe('new');

    const hashed = { method: 'GET', mode: 'cors', url: 'https://example.test/assets/index-a1b2c3d4.js' };
    sw.store.set(hashed.url, new Response('cached', { status: 200 }));
    const before = fetches;
    const hit = sw.fire('fetch', { request: hashed });
    expect(await (await hit.response!).text()).toBe('cached');
    await Promise.all(hit.waits);
    expect(fetches).toBe(before);
  });

  it('activate deletes the old cache version', async () => {
    const sw = await loadSw(async () => new Response('x'));
    const event = sw.fire('activate', {});
    await Promise.all(event.waits);
    expect(sw.deleted).toEqual(['ember-v1']);
  });
});
