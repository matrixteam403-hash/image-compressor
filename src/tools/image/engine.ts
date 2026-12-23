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
  /** The untouched original was smaller, so it is returned instead. */
  keptOriginal: boolean;
}

export const DEFAULT_IMAGE_SETTINGS: ImageSettings = {
  quality: 80,
  format: 'auto',
  maxWidth: 0,
  maxHeight: 0,
};

export function isImageFile(file: File): boolean {
  return /^image\/(jpeg|jpg|png|webp|avif|gif)$/i.test(file.type);
}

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
  return 'jpg';
}

async function keepOriginal(file: File): Promise<CompressedImage> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  const width = bitmap?.width ?? 0;
  const height = bitmap?.height ?? 0;
  bitmap?.close();
  return { blob: file, width, height, mime: 'image/gif', keptOriginal: true };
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

export async function compressImage(file: File, settings: ImageSettings): Promise<CompressedImage> {
  // A canvas keeps only the first GIF frame, so an animated GIF is left untouched.
  if (file.type === 'image/gif' || /\.gif$/i.test(file.name)) return keepOriginal(file);
  const bitmap = await createImageBitmap(file);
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

    const mime = outputMime(file, settings.format);
    // JPEG has no alpha channel; a white base keeps transparent PNGs readable.
    if (mime === 'image/jpeg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(bitmap, 0, 0, width, height);

    const blob = await canvasToBlob(canvas, mime, settings.quality);
    // Never trade a resize for a larger file: only fall back when the size is unchanged.
    const resized = scale < 1;
    if (!resized && blob.size >= file.size) {
      return { blob: file, width: bitmap.width, height: bitmap.height, mime: file.type || 'image/jpeg', keptOriginal: true };
    }
    return { blob, width, height, mime, keptOriginal: false };
  } finally {
    bitmap.close();
  }
}
