import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { compressImage } from '../src/tools/image/engine';
import { analyzeJpeg, stripJpeg, stripPng } from '../src/tools/metadata/engine';
import { conversionHasVideoTrack, fitDimensions, readVideoTags, stripVideoMetadata } from '../src/tools/video/engine';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('image compression regressions', () => {
  it('honors an explicitly selected output format even when the result is larger', async () => {
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ clearRect() {}, fillRect() {}, drawImage() {}, imageSmoothingEnabled: false, imageSmoothingQuality: 'low' }),
      toBlob: (callback: BlobCallback, type = 'image/png') => callback(new Blob([new Uint8Array(20)], { type })),
    };
    vi.stubGlobal('document', { createElement: () => canvas });
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }));

    const source = new File([new Uint8Array([1, 2])], 'tiny.png', { type: 'image/png' });
    const result = await compressImage(source, { quality: 80, format: 'jpeg', maxWidth: 0, maxHeight: 0 });

    expect(result.keptOriginal).toBe(false);
    expect(result.mime).toBe('image/jpeg');
    expect(result.blob.type).toBe('image/jpeg');
  });

  it('keeps the original format when an extension-identified source has no MIME type', async () => {
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ clearRect() {}, fillRect() {}, drawImage() {}, imageSmoothingEnabled: false, imageSmoothingQuality: 'low' }),
      toBlob: (callback: BlobCallback, type = 'image/png') => callback(new Blob([new Uint8Array(20)], { type })),
    };
    vi.stubGlobal('document', { createElement: () => canvas });
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }));

    const source = new File([new Uint8Array([1, 2])], 'photo.png', { type: '' });
    const result = await compressImage(source, { quality: 80, format: 'auto', maxWidth: 0, maxHeight: 0 });

    expect(result.keptOriginal).toBe(true);
    expect(result.blob).toBe(source);
    expect(result.mime).toBe('image/png');
  });
});

describe('metadata cleaner regressions', () => {
  it('detects and removes EXIF after legal JPEG marker fill bytes', () => {
    const jpeg = new Uint8Array([
      0xff, 0xd8, // SOI
      0xff, 0xff, 0xe1, 0x00, 0x06, 0x45, 0x78, 0x69, 0x66, // fill + APP1 + Exif
      0xff, 0xda, 0x00, 0x02, 0x11, 0x22, // SOS + image data
      0xff, 0xd9, // EOI
    ]);

    expect(analyzeJpeg(jpeg).map((finding) => finding.label)).toContain('EXIF (دوربین، تاریخ، GPS)');
    const cleaned = stripJpeg(jpeg);
    expect(new TextDecoder().decode(cleaned)).not.toContain('Exif');
    expect(cleaned.slice(-4)).toEqual(new Uint8Array([0x11, 0x22, 0xff, 0xd9]));
  });

  it('preserves unknown critical PNG chunks while removing text metadata', () => {
    const chunk = (type: string, data: number[] = []) => {
      const bytes = new Uint8Array(12 + data.length);
      const length = data.length;
      bytes[0] = (length >>> 24) & 0xff;
      bytes[1] = (length >>> 16) & 0xff;
      bytes[2] = (length >>> 8) & 0xff;
      bytes[3] = length & 0xff;
      bytes.set(new TextEncoder().encode(type), 4);
      bytes.set(data, 8);
      return bytes;
    };
    const source = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ...chunk('IHDR', new Array(13).fill(0)),
      ...chunk('ABCD', [1, 2, 3]),
      ...chunk('tEXt', [65, 61, 66]),
      ...chunk('IDAT', [0]),
      ...chunk('IEND'),
    ]);

    const cleaned = stripPng(source);
    const types: string[] = [];
    let offset = 8;
    while (offset + 12 <= cleaned.length) {
      const length = (cleaned[offset] * 0x1000000) + (cleaned[offset + 1] << 16) + (cleaned[offset + 2] << 8) + cleaned[offset + 3];
      types.push(new TextDecoder().decode(cleaned.subarray(offset + 4, offset + 8)));
      offset += length + 12;
    }

    expect(types).toContain('ABCD');
    expect(types).not.toContain('tEXt');
    expect(types).toContain('IDAT');
  });
});

describe('video track survival', () => {
  it('rejects an audio-only conversion instead of delivering a song-like file', () => {
    const audioOnly = { utilizedTracks: [{ isVideoTrack: () => false }] };
    const withVideo = { utilizedTracks: [{ isVideoTrack: () => false }, { isVideoTrack: () => true }] };
    // @ts-expect-error minimal track doubles for the guard
    expect(conversionHasVideoTrack(audioOnly)).toBe(false);
    // @ts-expect-error minimal track doubles for the guard
    expect(conversionHasVideoTrack(withVideo)).toBe(true);
  });
});

describe('video resolution bounds', () => {
  it('limits the longest side for portrait and landscape videos without upscaling', () => {
    expect(fitDimensions(1080, 1920, 720)).toEqual({ width: 406, height: 720 });
    expect(fitDimensions(1920, 1080, 720)).toEqual({ width: 720, height: 406 });
    expect(fitDimensions(360, 640, 720)).toEqual({ width: 360, height: 640 });
  });

  it('removes source container tags instead of copying them into the cleaned MP4', async () => {
    const bytes = await readFile(new URL('../.tmp-test/flower.mp4', import.meta.url));
    const source = new File([bytes], 'flower.mp4', { type: 'video/mp4' });
    const originalTags = await readVideoTags(source);
    expect(originalTags.length).toBeGreaterThan(0);

    const cleaned = await stripVideoMetadata(source, () => {});
    const cleanedTags = await readVideoTags(new File([cleaned], 'flower-clean.mp4', { type: 'video/mp4' }));
    expect(cleanedTags).toEqual([]);
  });
});
