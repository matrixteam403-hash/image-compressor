import { zipSync, type Zippable } from 'fflate';

export interface ZipEntry {
  name: string;
  data: Blob;
}

function uniqueName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) {
    taken.add(name);
    return name;
  }
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let n = 2;
  while (taken.has(`${base}-${n}${ext}`)) n++;
  const next = `${base}-${n}${ext}`;
  taken.add(next);
  return next;
}

export async function makeZip(entries: ZipEntry[], folder = 'ember'): Promise<Blob> {
  const files: Zippable = {};
  const taken = new Set<string>();
  for (const entry of entries) {
    const name = uniqueName(entry.name, taken);
    files[`${folder}/${name}`] = new Uint8Array(await entry.data.arrayBuffer());
  }
  const zipped = zipSync(files, { level: 0 });
  return new Blob([zipped as BlobPart], { type: 'application/zip' });
}
