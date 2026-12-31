import { zip, type Zippable } from 'fflate';
import { safeFileName } from './format';

export interface ZipEntry {
  name: string;
  data: Blob;
}

/**
 * Entry names are sanitized and made unique case-insensitively: Windows and
 * macOS filesystems treat `Photo.jpg` and `photo.jpg` as the same file, so a
 * case-sensitive check would let one silently overwrite the other on extract.
 */
function uniqueName(name: string, taken: Set<string>): string {
  const clean = safeFileName(name);
  if (!taken.has(clean.toLowerCase())) {
    taken.add(clean.toLowerCase());
    return clean;
  }
  const dot = clean.lastIndexOf('.');
  const base = dot > 0 ? clean.slice(0, dot) : clean;
  const ext = dot > 0 ? clean.slice(dot) : '';
  let n = 2;
  while (taken.has(`${base}-${n}${ext}`.toLowerCase())) n++;
  const next = `${base}-${n}${ext}`;
  taken.add(next.toLowerCase());
  return next;
}

export async function makeZip(entries: ZipEntry[], folder = 'ember'): Promise<Blob> {
  const files: Zippable = {};
  const taken = new Set<string>();
  const safeFolder = safeFileName(folder);
  for (const entry of entries) {
    const name = uniqueName(entry.name, taken);
    files[`${safeFolder}/${name}`] = new Uint8Array(await entry.data.arrayBuffer());
  }
  // fflate's async zip runs off the synchronous path (worker when available),
  // so packing a large batch does not freeze the page on a phone.
  const zipped = await new Promise<Uint8Array>((resolve, reject) => {
    zip(files, { level: 0 }, (error, data) => (error ? reject(error) : resolve(data)));
  });
  return new Blob([zipped as BlobPart], { type: 'application/zip' });
}
