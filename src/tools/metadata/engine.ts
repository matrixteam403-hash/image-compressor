/**
 * Lossless metadata removal for images (JPEG / PNG / WebP / GIF) plus
 * container-metadata removal for MP4 / MOV / WebM. Nothing leaves the browser.
 */
import { readVideoTags, stripVideoMetadata } from '../video/engine';

export type ImageKind = 'jpeg' | 'png' | 'webp' | 'gif' | 'avif' | 'heic' | 'mp4' | 'webm' | 'other';

export interface MetaFinding {
  label: string;
  bytes: number;
}

export interface MetaReport {
  supported: boolean;
  kind: ImageKind;
  findings: MetaFinding[];
  totalBytes: number;
}

const decoder = new TextDecoder('latin1');

/** Persian names for the video tags Ember can read and remove. */
const VIDEO_TAG_LABELS: Record<string, string> = {
  title: 'عنوان',
  description: 'توضیح',
  artist: 'سازنده',
  album: 'آلبوم',
  albumArtist: 'هنرمند آلبوم',
  genre: 'ژانر',
  date: 'تاریخ',
  creationTime: 'زمان ساخت',
  comment: 'یادداشت',
  lyrics: 'متن',
  trackNumber: 'شمارهٔ قطعه',
  tracksTotal: 'تعداد قطعه',
  discNumber: 'شمارهٔ دیسک',
  discsTotal: 'تعداد دیسک',
  beatsPerMinute: 'ضرب در دقیقه',
  images: 'تصویر جلد',
  raw: 'برچسب خام',
};

export function sniff(file: File, head: Uint8Array): ImageKind {
  const ascii = decoder.decode(head);
  if (head[0] === 0xff && head[1] === 0xd8) return 'jpeg';
  if (head[0] === 0x89 && ascii.slice(1, 4) === 'PNG') return 'png';
  if (ascii.slice(0, 4) === 'RIFF' && ascii.slice(8, 12) === 'WEBP') return 'webp';
  if (ascii.slice(0, 3) === 'GIF') return 'gif';
  if (ascii.slice(4, 8) === 'ftyp') {
    const brand = ascii.slice(8, 12);
    if (brand.startsWith('avi')) return 'avif';
    if (brand.startsWith('hei') || brand.startsWith('mif') || brand.startsWith('msf')) return 'heic';
    return 'mp4';
  }
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'webm';
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (ext && ['mp4', 'mov', 'm4v'].includes(ext)) return 'mp4';
  if (ext === 'webm') return 'webm';
  return 'other';
}

export function supportedKind(kind: ImageKind): boolean {
  return kind === 'jpeg' || kind === 'png' || kind === 'webp' || kind === 'gif' || kind === 'mp4' || kind === 'webm';
}

export function kindLabel(kind: ImageKind): string {
  const map: Partial<Record<ImageKind, string>> = {
    jpeg: 'JPEG',
    png: 'PNG',
    webp: 'WebP',
    gif: 'GIF',
    avif: 'AVIF',
    heic: 'HEIC',
    mp4: 'MP4 / MOV',
    webm: 'WebM',
  };
  return map[kind] ?? 'ناشناخته';
}

export async function readHead(file: File, bytes = 64): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(0, bytes).arrayBuffer());
}

/* ---------------- analysis ---------------- */

function u32be(b: Uint8Array, i: number): number {
  return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
}

function u32le(b: Uint8Array, i: number): number {
  return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
}

export function analyzeJpeg(buf: Uint8Array): MetaFinding[] {
  const findings: MetaFinding[] = [];
  const push = (label: string, bytes: number) => {
    const existing = findings.find((f) => f.label === label);
    if (existing) existing.bytes += bytes;
    else findings.push({ label, bytes });
  };

  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) break;
    while (i < buf.length && buf[i] === 0xff) i += 1;
    if (i >= buf.length) break;
    const marker = buf[i];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 1;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    const lengthOffset = i + 1;
    if (lengthOffset + 1 >= buf.length) break;
    const len = (buf[lengthOffset] << 8) | buf[lengthOffset + 1];
    if (len < 2) break;
    const end = lengthOffset + len;
    const chunk = decoder.decode(buf.subarray(lengthOffset + 2, Math.min(end, lengthOffset + 34)));

    if (marker === 0xe1 && chunk.startsWith('Exif')) push('EXIF (دوربین، تاریخ، GPS)', len + 2);
    else if (marker === 0xe1 && chunk.includes('http://ns.adobe.com/xap')) push('XMP', len + 2);
    else if (marker === 0xe2) push('پروفایل رنگ ICC', len + 2);
    else if (marker === 0xed) push('IPTC / فتوشاپ', len + 2);
    else if (marker === 0xee) push('Adobe APP14', len + 2);
    else if (marker === 0xfe) push('توضیحات (Comment)', len + 2);
    else if (marker >= 0xe0 && marker <= 0xef) push('APP' + (marker - 0xe0), len + 2);

    i = end;
  }
  return findings;
}

export function analyzePng(buf: Uint8Array): MetaFinding[] {
  const findings: MetaFinding[] = [];
  let i = 8;
  while (i + 8 <= buf.length) {
    const len = u32be(buf, i);
    const type = decoder.decode(buf.subarray(i + 4, i + 8));
    const total = len + 12;
    const labels: Record<string, string> = {
      tEXt: 'متن (tEXt)',
      zTXt: 'متن فشرده (zTXt)',
      iTXt: 'متن بین‌المللی (iTXt)',
      eXIf: 'EXIF',
      tIME: 'زمان ویرایش',
      iCCP: 'پروفایل رنگ ICC',
      pHYs: 'ابعاد چاپی',
      sPLT: 'پالت پیشنهادی',
      gIFg: 'متادیتای GIF',
    };
    if (labels[type]) findings.push({ label: labels[type], bytes: total });
    if (type === 'IEND') break;
    i += total;
  }
  return findings;
}

export function parseWebpChunks(buf: Uint8Array): { fourCC: string; start: number; size: number; total: number }[] {
  const chunks: { fourCC: string; start: number; size: number; total: number }[] = [];
  let i = 12;
  while (i + 8 <= buf.length) {
    const fourCC = decoder.decode(buf.subarray(i, i + 4));
    const size = u32le(buf, i + 4);
    const total = 8 + size + (size % 2);
    if (i + total > buf.length + 1) break;
    chunks.push({ fourCC, start: i, size, total });
    i += total;
  }
  return chunks;
}

export function analyzeWebp(buf: Uint8Array): MetaFinding[] {
  const findings: MetaFinding[] = [];
  for (const chunk of parseWebpChunks(buf)) {
    if (chunk.fourCC === 'EXIF') findings.push({ label: 'EXIF', bytes: chunk.total });
    else if (chunk.fourCC === 'XMP ') findings.push({ label: 'XMP', bytes: chunk.total });
    else if (chunk.fourCC === 'ICCP') findings.push({ label: 'پروفایل رنگ ICC', bytes: chunk.total });
  }
  return findings;
}

export function analyzeGif(buf: Uint8Array): MetaFinding[] {
  const findings: MetaFinding[] = [];
  let i = 13;
  if (buf.length > 10 && buf[10] & 0x80) {
    const gctSize = 3 * Math.pow(2, (buf[10] & 0x07) + 1);
    i += gctSize;
  }
  const readSubBlocks = (start: number): number => {
    let p = start;
    while (p < buf.length) {
      const size = buf[p];
      p += 1 + size;
      if (size === 0) break;
    }
    return p;
  };

  while (i < buf.length) {
    const b = buf[i];
    if (b === 0x3b) break;
    if (b === 0x21) {
      const label = buf[i + 1];
      const end = readSubBlocks(i + 2);
      if (label === 0xfe) findings.push({ label: 'توضیحات (Comment)', bytes: end - i });
      else if (label === 0xff) {
        const app = decoder.decode(buf.subarray(i + 3, i + 14));
        if (!app.startsWith('NETSCAPE')) findings.push({ label: `برنامه افزودنی ${app.trim() || 'APP'}`, bytes: end - i });
      } else if (label === 0x01) findings.push({ label: 'متن ساده', bytes: end - i });
      i = end;
    } else if (b === 0x2c) {
      const flags = buf[i + 9];
      i += 10;
      if (flags & 0x80) i += 3 * Math.pow(2, (flags & 0x07) + 1);
      i += 1; // LZW minimum code size
      i = readSubBlocks(i);
    } else {
      break;
    }
  }
  return findings;
}

export async function analyzeMetadata(file: File): Promise<MetaReport> {
  const head = await readHead(file);
  const kind = sniff(file, head);
  let findings: MetaFinding[] = [];

  if (kind === 'jpeg' || kind === 'png' || kind === 'webp' || kind === 'gif') {
    const buf = new Uint8Array(await file.arrayBuffer());
    if (kind === 'jpeg') findings = analyzeJpeg(buf);
    if (kind === 'png') findings = analyzePng(buf);
    if (kind === 'webp') findings = analyzeWebp(buf);
    if (kind === 'gif') findings = analyzeGif(buf);
  } else if (kind === 'mp4' || kind === 'webm') {
    // Only list tags the container really holds; a clean file reports nothing.
    const tags = await readVideoTags(file);
    findings = tags.map((tag) => ({ label: VIDEO_TAG_LABELS[tag.key] ?? tag.key, bytes: tag.bytes }));
  }

  return {
    supported: supportedKind(kind),
    kind,
    findings,
    totalBytes: findings.reduce((sum, f) => sum + f.bytes, 0),
  };
}

/* ---------------- lossless cleaners ---------------- */

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function stripJpeg(buf: Uint8Array): Uint8Array {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error('فایل JPEG معتبر نیست.');
  const out: Uint8Array[] = [buf.subarray(0, 2)];
  let i = 2;

  while (i < buf.length) {
    const markerStart = i;
    if (buf[i] !== 0xff) {
      out.push(buf.subarray(i));
      break;
    }
    while (i < buf.length && buf[i] === 0xff) i += 1;
    if (i >= buf.length) {
      out.push(buf.subarray(markerStart));
      break;
    }
    const marker = buf[i];
    if (marker === 0xd9) {
      out.push(buf.subarray(markerStart, i + 1));
      break;
    }
    if (marker === 0xda) {
      // Image data starts here; everything after it belongs to the scan.
      out.push(buf.subarray(markerStart));
      break;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.push(buf.subarray(markerStart, i + 1));
      i += 1;
      continue;
    }
    const lengthOffset = i + 1;
    if (lengthOffset + 1 >= buf.length) {
      out.push(buf.subarray(markerStart));
      break;
    }
    const len = (buf[lengthOffset] << 8) | buf[lengthOffset + 1];
    if (len < 2) {
      out.push(buf.subarray(markerStart));
      break;
    }
    const end = lengthOffset + len;
    if (end > buf.length) {
      out.push(buf.subarray(markerStart));
      break;
    }
    const isMeta = (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe;
    if (!isMeta) out.push(buf.subarray(markerStart, end));
    i = end;
  }
  return concat(out);
}

// acTL/fcTL/fdAT are the animated PNG (APNG) frames. Dropping them would turn
// an animation into one still picture, so they stay in the kept list.
const PNG_KEEP = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'gAMA',
  'cHRM',
  'sRGB',
  'sBIT',
  'bKGD',
  'acTL',
  'fcTL',
  'fdAT',
]);

export function stripPng(buf: Uint8Array): Uint8Array {
  const out: Uint8Array[] = [buf.subarray(0, 8)];
  let i = 8;
  while (i + 8 <= buf.length) {
    const len = u32be(buf, i);
    const typeStart = i + 4;
    const type = decoder.decode(buf.subarray(typeStart, typeStart + 4));
    const total = len + 12;
    if (i + total > buf.length) break;
    // Keep unknown critical chunks too; they may carry required image data.
    const isCritical = (buf[typeStart] & 0x20) === 0;
    if (PNG_KEEP.has(type) || isCritical) {
      out.push(buf.subarray(i, i + total));
    }
    i += total;
    if (type === 'IEND') break;
  }
  return concat(out);
}

export function stripWebp(buf: Uint8Array): Uint8Array {
  const chunks = parseWebpChunks(buf);
  const keep = chunks.filter((c) => c.fourCC !== 'EXIF' && c.fourCC !== 'XMP ' && c.fourCC !== 'ICCP');
  const parts: Uint8Array[] = [];
  const vp8x = keep.find((c) => c.fourCC === 'VP8X');

  for (const chunk of keep) {
    if (chunk.fourCC === 'VP8X' && chunk.size >= 10) {
      const copy = buf.slice(chunk.start, chunk.start + chunk.total);
      const flagsOffset = 8;
      copy[flagsOffset] = copy[flagsOffset] & ~(0x20 | 0x08 | 0x04);
      parts.push(copy);
    } else {
      parts.push(buf.subarray(chunk.start, chunk.start + chunk.total));
    }
  }

  const body = concat(parts);
  const header = new Uint8Array(12);
  header.set(buf.subarray(0, 12));
  const size = body.length + 4;
  header[4] = size & 0xff;
  header[5] = (size >> 8) & 0xff;
  header[6] = (size >> 16) & 0xff;
  header[7] = (size >> 24) & 0xff;
  if (!vp8x && keep.length === chunks.length) return buf.slice();
  return concat([header, body]);
}

export function stripGif(buf: Uint8Array): Uint8Array {
  const out: Uint8Array[] = [];
  let i = 13;
  if (buf.length > 10 && buf[10] & 0x80) {
    const gctSize = 3 * Math.pow(2, (buf[10] & 0x07) + 1);
    i += gctSize;
  }
  out.push(buf.subarray(0, i));

  const readSubBlocks = (start: number): number => {
    let p = start;
    while (p < buf.length) {
      const size = buf[p];
      p += 1 + size;
      if (size === 0) break;
    }
    return p;
  };

  while (i < buf.length) {
    const b = buf[i];
    if (b === 0x3b) {
      out.push(buf.subarray(i, i + 1));
      break;
    }
    if (b === 0x21) {
      const label = buf[i + 1];
      const end = readSubBlocks(i + 2);
      let keep = true;
      if (label === 0xfe) keep = false;
      else if (label === 0xff) {
        const app = decoder.decode(buf.subarray(i + 3, i + 14));
        keep = app.startsWith('NETSCAPE');
      } else if (label === 0x01) keep = false;
      if (keep) out.push(buf.subarray(i, end));
      i = end;
      continue;
    }
    if (b === 0x2c) {
      let p = i + 10;
      const flags = buf[i + 9];
      if (flags & 0x80) p += 3 * Math.pow(2, (flags & 0x07) + 1);
      p += 1;
      const end = readSubBlocks(p);
      out.push(buf.subarray(i, end));
      i = end;
      continue;
    }
    break;
  }
  return concat(out);
}

export interface CleanResult {
  blob: Blob;
  mime: string;
  removed: MetaFinding[];
}

export async function cleanFile(
  file: File,
  onProgress: (percent: number) => void = () => {},
): Promise<CleanResult> {
  const head = await readHead(file);
  const kind = sniff(file, head);
  if (!supportedKind(kind)) {
    throw new Error('این نوع فایل پشتیبانی نمی‌شود. فعلاً JPEG، PNG، WebP، GIF و ویدیوی MP4/MOV/WebM.');
  }

  if (kind === 'mp4' || kind === 'webm') {
    const blob = await stripVideoMetadata(file, onProgress);
    onProgress(100);
    return { blob, mime: kind === 'webm' ? 'video/webm' : 'video/mp4', removed: [] };
  }

  const buf = new Uint8Array(await file.arrayBuffer());
  const removed =
    kind === 'jpeg' ? analyzeJpeg(buf) : kind === 'png' ? analyzePng(buf) : kind === 'webp' ? analyzeWebp(buf) : analyzeGif(buf);

  let output: Uint8Array;
  let mime: string;
  if (kind === 'jpeg') {
    output = stripJpeg(buf);
    mime = 'image/jpeg';
  } else if (kind === 'png') {
    output = stripPng(buf);
    mime = 'image/png';
  } else if (kind === 'webp') {
    output = stripWebp(buf);
    mime = 'image/webp';
  } else {
    output = stripGif(buf);
    mime = 'image/gif';
  }

  if (output.length >= buf.length) {
    output = buf;
  }

  onProgress(100);
  return { blob: new Blob([output as BlobPart], { type: mime }), mime, removed };
}
