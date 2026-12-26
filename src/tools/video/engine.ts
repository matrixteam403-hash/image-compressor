import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  ConversionCanceledError,
  Input,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  QUALITY_LOW,
  QUALITY_MEDIUM,
  QUALITY_VERY_HIGH,
  QUALITY_VERY_LOW,
  Quality,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
  type AudioCodec,
  type MetadataTags,
  type Quality as QualityType,
  type VideoCodec,
} from 'mediabunny';

export type QualityPreset = 'tiny' | 'web' | 'social' | 'high' | 'best';
export type OutputFormat = 'mp4' | 'webm' | 'hevc' | 'av1';
export type Resolution = 'original' | '2160' | '1440' | '1080' | '720' | '480' | '360';
export type AudioMode = 'aac' | 'opus' | 'none';

export interface VideoSettings {
  quality: QualityPreset;
  format: OutputFormat;
  resolution: Resolution;
  targetMB: number | null;
  maxFps: 0 | 30 | 24 | 15;
  audio: AudioMode;
  audioBitrate: number;
  stripMetadata: boolean;
}

export interface VideoInfo {
  width: number;
  height: number;
  duration: number;
  bitrate: number;
}

export interface JobExtras {
  trimStart?: number;
  trimEnd?: number;
  rotate?: 0 | 90 | 180 | 270;
}

export interface EncodeResult {
  blob: Blob;
  width: number;
  height: number;
  /** Length of the output after the cut, in seconds. */
  duration: number;
  passes: number;
  /** Output is at or under the requested target size. */
  fits?: boolean;
  scaledDown?: boolean;
  /** Actual output format; the FFmpeg fallback always writes MP4. */
  format?: OutputFormat;
  /** True when the browser could not decode the source and FFmpeg did it. */
  usedFallback?: boolean;
}

export interface Progress {
  percent: number;
}

export const DEFAULT_VIDEO_SETTINGS: VideoSettings = {
  quality: 'web',
  format: 'mp4',
  resolution: 'original',
  targetMB: null,
  maxFps: 0,
  audio: 'aac',
  audioBitrate: 128,
  stripMetadata: true,
};

export const QUALITY_PRESETS: { value: QualityPreset; label: string; desc: string }[] = [
  { value: 'tiny', label: 'کوچکترین', desc: 'کوچکترین حجم، افت کیفیت محسوس' },
  { value: 'web', label: 'کم‌حجم', desc: 'مناسب ارسال و وب' },
  { value: 'social', label: 'متوازن', desc: 'مناسب شبکه‌های اجتماعی' },
  { value: 'high', label: 'کیفیت بالا', desc: 'نزدیک به فایل اصلی' },
  { value: 'best', label: 'بهترین', desc: 'بالاترین کیفیت، حجم بیشتر' },
];

export const RESOLUTIONS: { value: Resolution; label: string; pixels: string }[] = [
  { value: 'original', label: 'اصلی', pixels: '' },
  { value: '2160', label: '4K', pixels: '2160p' },
  { value: '1440', label: '2K', pixels: '1440p' },
  { value: '1080', label: 'Full HD', pixels: '1080p' },
  { value: '720', label: 'HD', pixels: '720p' },
  { value: '480', label: 'SD', pixels: '480p' },
  { value: '360', label: 'کم', pixels: '360p' },
];

export const FORMAT_LABELS: Record<OutputFormat, string> = {
  mp4: 'MP4 — H.264',
  webm: 'WebM — VP9',
  hevc: 'MP4 — H.265',
  av1: 'MP4 — AV1',
};

const CODECS: Record<OutputFormat, { video: VideoCodec; audio: AudioCodec; container: 'mp4' | 'webm' }> = {
  mp4: { video: 'avc', audio: 'aac', container: 'mp4' },
  webm: { video: 'vp9', audio: 'opus', container: 'webm' },
  hevc: { video: 'hevc', audio: 'aac', container: 'mp4' },
  av1: { video: 'av1', audio: 'aac', container: 'mp4' },
};

const QUALITY_MAP: Record<QualityPreset, QualityType> = {
  tiny: QUALITY_VERY_LOW,
  web: QUALITY_LOW,
  social: QUALITY_MEDIUM,
  high: QUALITY_HIGH,
  best: QUALITY_VERY_HIGH,
};

export class CancelledError extends Error {
  constructor() {
    super('cancelled');
    this.name = 'CancelledError';
  }
}

/**
 * The browser cannot decode this file's video codec (HEVC, AV1, ...).
 * Not a dead end: compressVideo catches it and retries through ffmpeg.wasm.
 */
export class UndecodableVideoError extends Error {
  constructor() {
    super('undecodable_source_codec');
    this.name = 'UndecodableVideoError';
  }
}

export function isVideoFile(file: File): boolean {
  const type = file.type.toLowerCase();
  if (type.startsWith('video/')) return true;
  return ['mp4', 'm4v', 'mov', 'webm', 'mkv'].includes(file.name.split('.').pop()?.toLowerCase() ?? '');
}

export function hasWebCodecs(): boolean {
  return typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined';
}

export interface Capabilities {
  supported: boolean;
  formats: OutputFormat[];
  hardware: boolean;
  /** Audio encoders this browser can really run. */
  audio: { aac: boolean; opus: boolean };
}

async function canEncodeAudioConfig(codec: 'aac' | 'opus'): Promise<boolean> {
  if (typeof AudioEncoder === 'undefined') return false;
  try {
    const supported = await AudioEncoder.isConfigSupported({
      codec: codec === 'aac' ? 'mp4a.40.2' : 'opus',
      sampleRate: 48000,
      numberOfChannels: 2,
      bitrate: 128000,
    });
    return supported.supported === true;
  } catch {
    return false;
  }
}

/** Ask the browser which output formats it can actually encode. */
export async function detectCapabilities(): Promise<Capabilities> {
  if (!hasWebCodecs()) return { supported: false, formats: [], hardware: false, audio: { aac: false, opus: false } };

  const formats: OutputFormat[] = [];
  let hardware = false;

  for (const format of Object.keys(CODECS) as OutputFormat[]) {
    const codec = CODECS[format].video;
    try {
      const ok = await canEncodeVideo(codec, { width: 1280, height: 720, quality: QUALITY_MEDIUM });
      if (!ok) continue;
      // HEVC/AV1 through software encoders are too slow to be useful.
      if (codec === 'hevc' || codec === 'av1') {
        const hw = await VideoEncoder.isConfigSupported({
          codec: codec === 'hevc' ? 'hev1.1.6.L93.B0' : 'av01.0.08M.08',
          width: 1280,
          height: 720,
          bitrate: 2_000_000,
          framerate: 30,
          hardwareAcceleration: 'prefer-hardware',
        });
        if (!hw.supported) continue;
        hardware = true;
      }
      if (codec === 'avc' || codec === 'vp9') hardware = true;
      formats.push(format);
    } catch {
      // codec not encodable on this platform
    }
  }

  const audio = { aac: await canEncodeAudioConfig('aac'), opus: await canEncodeAudioConfig('opus') };
  return { supported: formats.length > 0, formats, hardware, audio };
}

/** Read size, duration and bitrate with a hidden <video>. */
export function probeVideo(file: File): Promise<VideoInfo> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;

    const cleanup = () => {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    };

    video.onloadedmetadata = () => {
      const info: VideoInfo = {
        width: video.videoWidth,
        height: video.videoHeight,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        bitrate: video.duration > 0 ? (file.size * 8) / video.duration : 0,
      };
      cleanup();
      // A codec the browser cannot decode (HEVC, ...) can still report
      // metadata with a 0x0 picture; fall back to container metadata.
      if (!info.width || !info.height) {
        probeVideoMetadata(file).then(resolve, () => resolve(info));
        return;
      }
      resolve(info);
    };

    video.onerror = () => {
      cleanup();
      probeVideoMetadata(file).then(resolve, () => reject(new Error('این فایل خوانده نشد.')));
    };

    video.src = url;
  });
}

/** Container-level probe for codecs the browser itself cannot play. */
async function probeVideoMetadata(file: File): Promise<VideoInfo> {
  let input: Input | null = null;
  try {
    input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('no video track');
    const duration =
      (await input.getDurationFromMetadata().catch(() => null)) ??
      (await track.computeDuration().catch(() => 0));
    return {
      width: await track.getDisplayWidth(),
      height: await track.getDisplayHeight(),
      duration: duration || 0,
      bitrate: duration > 0 ? (file.size * 8) / duration : 0,
    };
  } finally {
    input?.dispose();
  }
}

/**
 * Average source frame rate. The bitrate plan and the "max fps" setting both
 * need it: a plan made for 30 fps on a 60 fps source overshoots the target,
 * and a cap that is never passed to the encoder does nothing.
 */
export async function readFrameRate(file: File): Promise<number> {
  let input: Input | null = null;
  try {
    input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track) return 0;
    const stats = await track.computePacketStats(60);
    return stats.averagePacketRate || 0;
  } catch {
    return 0;
  } finally {
    input?.dispose();
  }
}

/** First-frame thumbnail data URL for the file card. */
export function videoThumbnail(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    let settled = false;

    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(value);
    };

    const timer = setTimeout(() => finish(null), 6000);

    video.onloadeddata = () => {
      try {
        video.currentTime = Math.min(0.6, Math.max(0.05, (video.duration || 1) / 10));
      } catch {
        finish(null);
      }
    };

    video.onseeked = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 160;
        canvas.height = Math.max(1, Math.round((video.videoHeight / Math.max(1, video.videoWidth)) * 160));
        const ctx = canvas.getContext('2d');
        if (!ctx) return finish(null);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        clearTimeout(timer);
        finish(canvas.toDataURL('image/jpeg', 0.7));
      } catch {
        finish(null);
      }
    };

    video.onerror = () => finish(null);
    video.src = url;
  });
}

/* ---------- size-target planning (same maths as Squash) ---------- */

const MIN_BITS_PER_PIXEL: Record<VideoCodec, number> = {
  avc: 0.07,
  vp9: 0.055,
  hevc: 0.05,
  av1: 0.045,
} as Record<VideoCodec, number>;

const SAFETY = 0.95;
const MIN_VIDEO_BITRATE = 150_000;
const LADDER = [2160, 1440, 1080, 720, 540, 480, 360, 240];
const AUTO_FLOOR = 360;
const RETRY_FLOOR = 240;
const FILL_GOAL = 0.8;
const MAX_PASSES = 3;

function even(n: number): number {
  return Math.max(2, Math.round(n / 2) * 2);
}

export function fitDimensions(width: number, height: number, maxSide: number) {
  const srcLong = Math.max(width, height);
  if (!maxSide || maxSide >= srcLong) return { width: even(width), height: even(height) };
  const scale = maxSide / srcLong;
  return { width: even(width * scale), height: even(height * scale) };
}

function bitsPerPixel(bitrate: number, width: number, height: number, fps: number): number {
  return bitrate / (width * height * fps);
}

function planForTarget(opts: {
  width: number;
  height: number;
  duration: number;
  targetBytes: number;
  codec: VideoCodec;
  audio: AudioMode;
  audioBitrate: number;
  requestedLongSide: number | null;
  sourceBitrate?: number;
  sourceFps?: number;
  maxFrameRate?: number;
  minLongSide?: number;
}) {
  const { width, height, codec } = opts;
  const duration = Math.max(opts.duration, 0.1);
  const budgetBitsPerSec = (opts.targetBytes * 8 * SAFETY) / duration;

  let audioBitrate = 0;
  if (opts.audio !== 'none') {
    audioBitrate = Math.min(opts.audioBitrate, Math.max(48_000, budgetBitsPerSec * 0.15));
  }

  let videoBitrate = Math.max(MIN_VIDEO_BITRATE, budgetBitsPerSec - audioBitrate);
  if (opts.sourceBitrate && opts.sourceBitrate > 0) {
    videoBitrate = Math.min(videoBitrate, Math.round(opts.sourceBitrate * 0.95));
  }
  videoBitrate = Math.round(videoBitrate);

  const fps = Math.min(
    opts.sourceFps && opts.sourceFps > 0 ? opts.sourceFps : 30,
    opts.maxFrameRate && opts.maxFrameRate > 0 ? opts.maxFrameRate : 30,
  );
  const threshold = MIN_BITS_PER_PIXEL[codec] ?? 0.07;
  const srcLong = Math.max(width, height);

  let dims: { width: number; height: number };
  if (opts.requestedLongSide) {
    dims = fitDimensions(width, height, opts.requestedLongSide);
  } else {
    const rungs = [srcLong, ...LADDER.filter((r) => r < srcLong)];
    const floor = Math.min(opts.minLongSide ?? AUTO_FLOOR, srcLong);
    const eligible = rungs.filter((r) => r >= floor);
    let chosen = eligible[eligible.length - 1] ?? srcLong;
    for (const rung of eligible) {
      const d = fitDimensions(width, height, rung);
      if (bitsPerPixel(videoBitrate, d.width, d.height, fps) >= threshold) {
        chosen = rung;
        break;
      }
    }
    dims = fitDimensions(width, height, chosen);
  }

  return {
    width: dims.width,
    height: dims.height,
    videoBitrate,
    audioBitrate: Math.round(audioBitrate),
    scaledDown: dims.width < even(width) || dims.height < even(height),
  };
}

/** Apply the resolution setting, or use the target plan when a size target is set. */
function targetDims(source: { width: number; height: number }, settings: VideoSettings) {
  const maxSide = settings.resolution === 'original' ? null : Number(settings.resolution);
  if (!maxSide) return { width: even(source.width), height: even(source.height) };
  return fitDimensions(source.width, source.height, maxSide);
}

export async function compressVideo(
  file: File,
  info: VideoInfo,
  settings: VideoSettings,
  onProgress: (progress: Progress) => void,
  signal: AbortSignal,
  extras: JobExtras = {},
): Promise<EncodeResult> {
  const { video, container } = CODECS[settings.format];
  const rotate = extras.rotate ?? 0;
  const sideways = rotate === 90 || rotate === 270;
  // A quarter turn swaps the sides, so all planning happens in output space.
  const source = {
    width: sideways ? info.height : info.width,
    height: sideways ? info.width : info.height,
  };
  const trimStart = Math.max(0, Math.min(extras.trimStart ?? 0, info.duration || 0));
  const trimEnd =
    extras.trimEnd && extras.trimEnd > trimStart
      ? info.duration > 0
        ? Math.min(extras.trimEnd, info.duration)
        : extras.trimEnd
      : info.duration;
  const effectiveDuration = trimEnd > trimStart ? trimEnd - trimStart : info.duration;
  const targetBytes =
    settings.targetMB && effectiveDuration > 0 ? Math.round(settings.targetMB * 1024 * 1024) : undefined;
  const requestedLongSide = settings.resolution === 'original' ? null : Number(settings.resolution);
  // The bitrate plan needs the real frame rate, and the encoder needs the cap.
  const sourceFps = await readFrameRate(file);
  const frameRate =
    settings.maxFps > 0 && (!sourceFps || settings.maxFps < sourceFps - 0.5) ? settings.maxFps : undefined;

  let budget = targetBytes ?? 0;
  let passes = 0;
  let best: { blob: Blob; width: number; height: number; scaledDown: boolean } | undefined;
  let last: EncodeResult | undefined;

  const maxPasses = targetBytes ? MAX_PASSES : 1;

  while (passes < maxPasses) {
    if (signal.aborted) throw new CancelledError();
    passes++;

    let width: number;
    let height: number;
    let videoBitrate: number | undefined;
    let scaledDown = false;

    if (targetBytes) {
      const plan = planForTarget({
        width: even(source.width),
        height: even(source.height),
        duration: effectiveDuration,
        targetBytes: budget,
        codec: video,
        audio: settings.audio,
        audioBitrate: settings.audioBitrate * 1000,
        requestedLongSide,
        sourceBitrate: info.bitrate,
        sourceFps: sourceFps || undefined,
        maxFrameRate: settings.maxFps || undefined,
        minLongSide: passes > 1 ? RETRY_FLOOR : undefined,
      });
      width = plan.width;
      height = plan.height;
      videoBitrate = plan.videoBitrate;
      scaledDown = plan.scaledDown;
    } else {
      const dims = targetDims(source, settings);
      width = dims.width;
      height = dims.height;
      scaledDown = dims.width < even(source.width) || dims.height < even(source.height);
    }

    const report = (percent: number) =>
      onProgress({
        percent: targetBytes && passes > 1 ? Math.round(((passes - 1 + percent / 100) / MAX_PASSES) * 100) : percent,
      });

    let blob: Blob;
    try {
      if (!hasWebCodecs()) throw new UndecodableVideoError();
      blob = await encodePass(file, settings, {
        video,
        container,
        width,
        height,
        videoBitrate,
        trimStart,
        trimEnd,
        rotate,
        frameRate,
        signal,
        onProgress: report,
      });
    } catch (error) {
      if (signal.aborted) throw new CancelledError();
      if (!(error instanceof UndecodableVideoError)) throw error;
      // The browser cannot decode this codec in any engine (HEVC, AV1,
      // ...). FFmpeg.wasm decodes it itself and writes MP4 H.264 + AAC.
      const { transcodeWithFfmpeg } = await import('./ffmpegFallback');
      blob = await transcodeWithFfmpeg(
        file,
        {
          width,
          height,
          quality: settings.quality,
          videoBitrate,
          audio: settings.audio === 'none' ? 'none' : 'aac',
          audioBitrateKbps: settings.audioBitrate,
          trimStart,
          trimDuration: trimEnd > trimStart ? trimEnd - trimStart : undefined,
          rotate,
          frameRate,
          stripMetadata: settings.stripMetadata,
        },
        report,
        signal,
      );
      await assertOutputHasVideo(blob);
      return {
        blob,
        width,
        height,
        duration: effectiveDuration,
        passes,
        scaledDown,
        fits: targetBytes ? blob.size <= targetBytes : undefined,
        format: 'mp4',
        usedFallback: true,
      };
    }

    last = { blob, width, height, duration: effectiveDuration, passes, scaledDown };

    if (!targetBytes) break;

    if (blob.size <= budget) {
      if (!best || blob.size > best.blob.size) best = { blob, width, height, scaledDown };
      if (blob.size >= budget * FILL_GOAL) break;
      if (info.bitrate && (videoBitrate ?? 0) >= Math.round(info.bitrate * 0.95) - 1) break;
      budget = Math.min(budget * 1.25, targetBytes);
      continue;
    }

    if ((videoBitrate ?? 0) <= MIN_VIDEO_BITRATE) break;
    const ratio = targetBytes / blob.size;
    budget = Math.max(1, Math.round(budget * ratio * 0.96));
    if (budget >= targetBytes && passes > 0) break;
  }

  const chosen = best ?? last;
  if (!chosen) throw new Error('خروجی ساخته نشد.');

  return {
    blob: chosen.blob,
    width: chosen.width,
    height: chosen.height,
    duration: effectiveDuration,
    passes,
    fits: targetBytes ? chosen.blob.size <= targetBytes : undefined,
    scaledDown: chosen.scaledDown,
  };
}

async function encodePass(
  file: File,
  settings: VideoSettings,
  opts: {
    video: VideoCodec;
    container: 'mp4' | 'webm';
    width: number;
    height: number;
    videoBitrate?: number;
    trimStart: number;
    trimEnd: number;
    /** Output frame rate; undefined keeps the source rate. */
    frameRate?: number;
    rotate: 0 | 90 | 180 | 270;
    signal: AbortSignal;
    onProgress: (percent: number) => void;
  },
): Promise<Blob> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const target = new BufferTarget();
  const output = new Output({
    format: opts.container === 'mp4' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
    target,
  });

  // The muxer copies the source tags but never the creation time; it stamps the
  // current date instead. With metadata kept, the source date must be read and
  // written back by hand. With it removed, no date is written at all.
  let tags: TagsOption;
  if (settings.stripMetadata) {
    tags = { creationTime: null };
  } else {
    const sourceTags = await input.getMetadataTags().catch(() => null);
    const sourceCreation = sourceTags?.creationTime ?? null;
    tags = (inputTags) => ({ ...inputTags, creationTime: sourceCreation });
  }

  const quality = QUALITY_MAP[settings.quality];
  const rateControl = opts.videoBitrate ? { bitrate: opts.videoBitrate } : { quality };

  const audio =
    settings.audio === 'none'
      ? { discard: true as const }
      : {
          codec: settings.audio as AudioCodec,
          quality: new Quality({ bitrate: settings.audioBitrate * 1000 }),
          sampleRate: 48000,
          numberOfChannels: 2,
        };

  const conversion = await Conversion.init({
    input,
    output,
    video: {
      codec: opts.video,
      ...rateControl,
      width: opts.width,
      height: opts.height,
      ...(opts.frameRate ? { frameRate: opts.frameRate } : {}),
      fit: 'contain',
      keyFrameInterval: 2,
      ...(opts.frameRate ? { frameRate: opts.frameRate } : {}),
      hardwareAcceleration: opts.video === 'av1' || opts.video === 'hevc' ? 'prefer-hardware' : 'no-preference',
      ...(opts.rotate ? { rotate: opts.rotate, allowTransformationMetadata: false } : {}),
      forceTranscode: true,
    },
    audio,
    ...(opts.trimEnd > opts.trimStart ? { trim: { start: opts.trimStart, end: opts.trimEnd } } : {}),
    tags,
    showWarnings: false,
  });

  if (!conversion.isValid) {
    const bad = conversion.discardedTracks.find(
      (d) => d.reason === 'undecodable_source_codec' || d.reason === 'unknown_source_codec',
    );
    if (bad) throw new UndecodableVideoError();
    throw new Error('این ویدیو با تنظیمات انتخاب‌شده تبدیل نمی‌شود.');
  }
  if (!conversionHasVideoTrack(conversion)) {
    throw new UndecodableVideoError();
  }

  conversion.onProgress = (progress: number) => opts.onProgress(Math.round(progress * 100));

  const onAbort = () => void conversion.cancel();
  opts.signal.addEventListener('abort', onAbort, { once: true });
  if (opts.signal.aborted) {
    await conversion.cancel();
    throw new CancelledError();
  }

  try {
    await conversion.execute();
  } catch (error) {
    if (error instanceof ConversionCanceledError || opts.signal.aborted) throw new CancelledError();
    throw error;
  } finally {
    opts.signal.removeEventListener('abort', onAbort);
  }

  if (!target.buffer) throw new Error('خروجی ساخته نشد. حجم هدف یا رزولوشن را کم کنید.');
  const blob = new Blob([target.buffer], { type: opts.container === 'mp4' ? 'video/mp4' : 'video/webm' });
  await assertOutputHasVideo(blob);
  return blob;
}

type TagsOption = MetadataTags | ((inputTags: MetadataTags) => MetadataTags);

/**
 * mediabunny keeps a conversion "valid" when it discards the video track
 * (e.g. the browser cannot decode the source codec) as long as the audio
 * track remains — silently producing an audio-only file that players treat
 * as a song. A video job must never succeed without a video track.
 */
export function conversionHasVideoTrack(conversion: Pick<Conversion, 'utilizedTracks'>): boolean {
  return conversion.utilizedTracks.some((track) => track.isVideoTrack());
}

const VIDEO_TRACK_DROPPED_ERROR =
  'خروجی ترک ویدیو نداشت و برای جلوگیری از فایل خراب (فقط صدا) متوقف شد. تنظیمات دیگری را امتحان کنید.';

/** Re-open the finished blob and confirm a real video track survived muxing. */
async function assertOutputHasVideo(blob: Blob): Promise<void> {
  let input: Input | null = null;
  try {
    input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error(VIDEO_TRACK_DROPPED_ERROR);
  } finally {
    input?.dispose();
  }
}

/** Read the descriptive tags a container really holds, so the report is true. */
export async function readVideoTags(file: File): Promise<{ key: string; bytes: number }[]> {
  let input: Input | null = null;
  try {
    input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const tags = (await input.getMetadataTags()) as Record<string, unknown>;
    const found: { key: string; bytes: number }[] = [];
    for (const [key, value] of Object.entries(tags ?? {})) {
      if (value === undefined || value === null || value === '') continue;
      if (Array.isArray(value) && value.length === 0) continue;
      found.push({ key, bytes: typeof value === 'string' ? value.length : 0 });
    }
    return found;
  } catch {
    return [];
  } finally {
    input?.dispose();
  }
}

/** Remove container/track metadata without re-encoding the picture. */
export async function stripVideoMetadata(file: File, onProgress: (percent: number) => void): Promise<Blob> {
  const container: 'mp4' | 'webm' = /\.webm$/i.test(file.name) || file.type.includes('webm') ? 'webm' : 'mp4';
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const target = new BufferTarget();
  const output = new Output({
    format: container === 'mp4' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
    target,
  });

  // The conversion otherwise copies every source tag by default. An explicit
  // empty tag set removes descriptive/raw tags and prevents a new creation date.
  const conversion = await Conversion.init({ input, output, tags: { creationTime: null, raw: {} }, showWarnings: false });
  if (!conversion.isValid || !conversionHasVideoTrack(conversion)) {
    throw new Error('این فایل را نمی‌توان بدون کدگذاری دوباره تمیز کرد. از ابزار فشرده‌سازی ویدیو استفاده کنید.');
  }
  conversion.onProgress = (progress: number) => onProgress(Math.round(progress * 100));
  await conversion.execute();
  if (!target.buffer) throw new Error('خروجی ساخته نشد.');
  const blob = new Blob([target.buffer], { type: container === 'mp4' ? 'video/mp4' : 'video/webm' });
  await assertOutputHasVideo(blob);
  return blob;
}

export function audioCodecFor(format: OutputFormat): AudioMode {
  return format === 'webm' ? 'opus' : 'aac';
}

export async function canEncodeAudioCodec(codec: 'aac' | 'opus'): Promise<boolean> {
  try {
    return await canEncodeAudio(codec, {
      sampleRate: 48000,
      numberOfChannels: 2,
      quality: new Quality({ bitrate: 128000 }),
    });
  } catch {
    return false;
  }
}

export function outputExtension(format: OutputFormat): string {
  return format === 'webm' ? 'webm' : 'mp4';
}
