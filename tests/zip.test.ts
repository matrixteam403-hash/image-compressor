import { describe, expect, it } from 'vitest';
import { unzipSync } from 'fflate';
import { makeZip } from '../src/lib/zip';

const bytesOf = async (blob: Blob) => unzipSync(new Uint8Array(await blob.arrayBuffer()));

describe('makeZip', () => {
  it('round-trips file contents under the chosen folder', async () => {
    const blob = await makeZip([{ name: 'a.txt', data: new Blob(['hello']) }], 'out');
    expect(blob.type).toBe('application/zip');
    const files = await bytesOf(blob);
    expect(new TextDecoder().decode(files['out/a.txt'])).toBe('hello');
  });

  it('produces a valid empty archive when there are no entries', async () => {
    const files = await bytesOf(await makeZip([]));
    expect(Object.keys(files)).toHaveLength(0);
  });

  it('keeps duplicate names apart without losing data', async () => {
    const blob = await makeZip([
      { name: 'p.jpg', data: new Blob(['1']) },
      { name: 'p.jpg', data: new Blob(['2']) },
      { name: 'P.JPG', data: new Blob(['3']) },
    ]);
    const files = await bytesOf(blob);
    const contents = Object.values(files).map((d) => new TextDecoder().decode(d)).sort();
    expect(contents).toEqual(['1', '2', '3']);
  });
});
