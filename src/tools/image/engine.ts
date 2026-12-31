export type ImageFormat = 'auto' | 'jpeg' | 'webp' | 'png';

export interface ImageSettings {
  quality: number;
  format: ImageFormat;
  maxWidth: number;
  maxHeight: number;
}

export interface CompressedImage {
  blob: Blob;
  width: number;
  height: number;
  mime: string;
  /** The untouched original is returned instead of an encoded file. */
  keptOriginal: boolean;
  /** Why the original came back: an animated PNG or GIF, or a smaller source file. */
  keptReason?: 'gif' | 'apng' | 'smaller';
  /** Frames found in a GIF, so a still GIF is not called animated. */
  gifFrames?: number;
  /** Frames the APNG control block promises; the canvas keeps only the first. */
  apngFrames?: number;
}

export const DEFAULT_IMAGE_SETTINGS: ImageSettings = {
  quality: 80,
  format: 'auto',
  maxWidth: 0,
  maxHeight: 0,
};

export function isImageFile(file: File): boolean {
  if (/^image\/(jpeg|jpg|png|webp|avif|gif)$/i.test(file.type)) return true;
  // Some browsers hand over an empty type for AVIF/WebP files. A file literally
  // named ".png" has no base name and is not accepted on extension alone.
  const dot = file.name.lastIndexOf('.');
  if (dot <= 0 || !file.name.slice(0, dot).replace(/\./g, '').trim()) return false;
  return /^(jpe?g|png|webp|avif|gif)$/i.test(file.name.slice(dot + 1));
}

export const IMAGE_QUALITY_PRESETS = [
  { value: 60, label: 'کوچک', hint: 'کوچک‌ترین حجم؛ برای پیش‌نمایش و تصویر پس‌زمینه.' },
  { value: 75, label: 'متعادل', hint: 'تعادل خوب حجم و کیفیت برای وب.' },
  { value: 80, label: 'پیش‌فرض', hint: 'انتخاب امن برای بیشتر عکس‌ها و شبکه‌های اجتماعی.' },
  { value: 90, label: 'کیفیت بالا', hint: 'برای عکس مهم، متن ریز و چاپ.' },
];

function outputMime(file: File, format: ImageFormat): string {
  if (format === 'jpeg') return 'image/jpeg';
  if (format === 'webp') return 'image/webp';
  if (format === 'png') return 'image/png';
  // Automatic: keep JPEG/WebP, move PNG to WebP so it actually gets smaller.
  if (file.type === 'image/png' || /\.png$/i.test(file.name)) return 'image/webp';
  if (file.type === 'image/webp' || /\.webp$/i.test(file.name)) return 'image/webp';
  return 'image/jpeg';
}

export function outputExtension(mime: string): string {
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/png') return 'png';
  // An animated GIF is kept as-is, so the download must keep its .gif name.
  if (mime === 'image/gif') return 'gif';
  if (mime === 'image/avif') return 'avif';
  return 'jpg';
}

function sourceMime(file: File): string {
  if (file.type) return file.type.toLowerCase() === 'image/jpg' ? 'image/jpeg' : file.type;
  const extension = file.name.split('.').pop()?.toLowerCase();
  if (extension === 'png') return 'image/png';
  if (extension === 'webp') return 'image/webp';
  if (extension === 'gif') return 'image/gif';
  if (extension === 'avif') return 'image/avif';
  return 'image/jpeg';
}

/** Walk the GIF blocks and count image descriptors (one per frame). */
export function countGifFrames(buf: Uint8Array): number {
  if (buf.length < 13) return 0;
  let i = 13;
  if (buf[10] & 0x80) i += 3 * 2 ** ((buf[10] & 0x07) + 1);
  const skipSubBlocks = (start: number) => {
    let p = start;
    while (p < buf.length) {
      const size = buf[p];
      p += 1 + size;
      if (size === 0) break;
    }
    return p;
  };
  let frames = 0;
  while (i < buf.length) {
    const b = buf[i];
    if (b === 0x3b) break;
    if (b === 0x21) {
      i = skipSubBlocks(i + 2);
      continue;
    }
    if (b === 0x2c) {
      if (i + 10 > buf.length) break;
      frames++;
      const flags = buf[i + 9];
      let p = i + 10;
      if (flags & 0x80) p += 3 * 2 ** ((flags & 0x07) + 1);
      p += 1; // LZW minimum code size
      i = skipSubBlocks(p);
      continue;
    }
    break;
  }
  return frames;
}

/**
 * Decode with EXIF orientation applied. The spec default is `from-image` in
 * modern engines, but older Safari differed, so portrait phone photos could
 * come out rotated (and width/height swapped vs. the preview). Engines that
 * reject the options bag fall back to a plain decode.
 */
export async function decodeBitmap(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return createImageBitmap(file);
  }
}

async function keepOriginal(file: File, reason: 'gif' | 'apng' | 'smaller'): Promise<CompressedImage> {
  const bitmap = await decodeBitmap(file).catch(() => null);
  const width = bitmap?.width ?? 0;
  const height = bitmap?.height ?? 0;
  bitmap?.close();
  return { blob: file, width, height, mime: sourceMime(file), keptOriginal: true, keptReason: reason };
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('ساخت خروجی ناموفق بود.'))),
      mime,
      mime === 'image/png' ? undefined : Math.min(1, Math.max(0.05, quality / 100)),
    );
  });
}

/**
 * Read the APNG control block (acTL) that sits before the first IDAT chunk.
 * A plain PNG has none, so this tells an animation from a still picture.
 */
export function readApngInfo(buf: Uint8Array): { frames: number } | null {
  if (buf.length < 20) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let i = 8;
  while (i + 12 <= buf.length) {
    const length = view.getUint32(i);
    const type = String.fromCharCode(buf[i + 4], buf[i + 5], buf[i + 6], buf[i + 7]);
    // Image data comes first for a still PNG, so no acTL means no animation.
    if (type === 'IDAT' || type === 'IEND') return null;
    if (type === 'acTL' && length >= 8 && i + 16 <= buf.length) {
      const frames = view.getUint32(i + 8);
      if (frames > 1) return { frames };
      return null;
    }
    i += 12 + length;
  }
  return null;
}

export async function compressImage(file: File, settings: ImageSettings): Promise<CompressedImage> {
  // A canvas keeps only the first frame, so an animation is left untouched.
  if (file.type === 'image/gif' || /\.gif$/i.test(file.name)) {
    const kept = await keepOriginal(file, 'gif');
    const bytes = new Uint8Array(await file.arrayBuffer());
    return { ...kept, gifFrames: countGifFrames(bytes) };
  }
  if (file.type === 'image/png' || /\.png$/i.test(file.name)) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const apng = readApngInfo(bytes);
    if (apng) {
      const kept = await keepOriginal(file, 'apng');
      return { ...kept, apngFrames: apng.frames };
    }
  }
  const bitmap = await decodeBitmap(file);
  try {
    const maxW = settings.maxWidth > 0 ? settings.maxWidth : Infinity;
    const maxH = settings.maxHeight > 0 ? settings.maxHeight : Infinity;
    const scale = Math.min(1, maxW / bitmap.width, maxH / bitmap.height);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('مرورگر بوم نقاشی را پشتیبانی نمی‌کند.');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const primary = outputMime(file, settings.format);
    // "auto" also tries WebP, which usually beats JPEG for the same look.
    const candidates = settings.format === 'auto' ? Array.from(new Set([primary, 'image/webp'])) : [primary];

    let best: { blob: Blob; mime: string } | null = null;
    for (const mime of candidates) {
      ctx.clearRect(0, 0, width, height);
      // JPEG has no alpha channel; a white base keeps transparent PNGs readable.
      if (mime === 'image/jpeg') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
      }
      ctx.drawImage(bitmap, 0, 0, width, height);
      const blob = await canvasToBlob(canvas, mime, settings.quality);
      // A browser without WebP encoding silently returns PNG bytes for a
      // WebP request. Trust the blob's own type, so the recorded mime (and
      // the download extension derived from it) matches the actual bytes.
      const actualMime = blob.type || mime;
      if (!best || blob.size < best.blob.size) best = { blob, mime: actualMime };
    }

    const chosen = best!;
    // Never trade a resize for a larger file.
    const resized = scale < 1;
    if (settings.format === 'auto' && !resized && chosen.blob.size >= file.size) {
      return {
        blob: file,
        width: bitmap.width,
        height: bitmap.height,
        mime: sourceMime(file),
        keptOriginal: true,
        keptReason: 'smaller',
      };
    }
    return { blob: chosen.blob, width, height, mime: chosen.mime, keptOriginal: false };
  } finally {
    bitmap.close();
  }
}
