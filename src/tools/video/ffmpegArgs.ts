import type { AudioMode, QualityPreset } from './engine';

/**
 * Pure argument builder for the ffmpeg.wasm fallback, kept separate from the
 * wasm loader so it can be unit-tested in Node.
 *
 * The fallback exists for sources the browser cannot decode at all (HEVC,
 * AV1, VP9 in MKV/MOV, ...): mediabunny rides on WebCodecs, so those files
 * fail in every browser. FFmpeg decodes them itself and writes MP4
 * (H.264 + AAC), which every player recognises as video.
 */

export interface FfmpegFallbackOptions {
  inputName: string;
  outputName: string;
  width: number;
  height: number;
  quality: QualityPreset;
  /** Planned video bitrate for a size target; undefined means CRF quality. */
  videoBitrate?: number;
  audio: AudioMode;
  audioBitrateKbps: number;
  trimStart: number;
  /** Seconds to keep after trimStart; 0/undefined keeps the rest. */
  trimDuration?: number;
  rotate: 0 | 90 | 180 | 270;
  frameRate?: number;
  stripMetadata: boolean;
}

/** x264 CRF per quality preset, roughly matching the mediabunny presets. */
export const CRF_BY_QUALITY: Record<QualityPreset, number> = {
  tiny: 32,
  web: 28,
  social: 25,
  high: 21,
  best: 18,
};

const TRANSPOSE: Record<number, string[]> = {
  90: ['transpose=1'],
  180: ['hflip', 'vflip'],
  270: ['transpose=2'],
};

export function buildFfmpegArgs(opts: FfmpegFallbackOptions): string[] {
  const filters = [
    ...(TRANSPOSE[opts.rotate] ?? []),
    `scale=${opts.width}:${opts.height}:flags=lanczos`,
    ...(opts.frameRate ? [`fps=${opts.frameRate}`] : []),
    'format=yuv420p',
  ];

  const args: string[] = ['-hide_banner', '-y'];
  // Input seeking is fast and frame-accurate enough once re-encoding.
  if (opts.trimStart > 0) args.push('-ss', String(opts.trimStart));
  args.push('-i', opts.inputName);
  if (opts.trimDuration && opts.trimDuration > 0) args.push('-t', String(opts.trimDuration));

  args.push(
    '-map', '0:v:0',
    // Optional audio: files without a sound track must not fail the job.
    ...(opts.audio === 'none' ? [] : ['-map', '0:a:0?']),
    '-vf', filters.join(','),
    '-c:v', 'libx264',
    // Single-thread wasm is slow; veryfast keeps long videos bearable.
    '-preset', 'veryfast',
    '-profile:v', 'high',
  );

  if (opts.videoBitrate) {
    args.push(
      '-b:v', String(Math.round(opts.videoBitrate)),
      '-maxrate', String(Math.round(opts.videoBitrate)),
      '-bufsize', String(Math.round(opts.videoBitrate * 2)),
    );
  } else {
    args.push('-crf', String(CRF_BY_QUALITY[opts.quality]));
  }

  if (opts.audio === 'none') {
    args.push('-an');
  } else {
    args.push('-c:a', 'aac', '-b:a', `${opts.audioBitrateKbps}k`, '-ac', '2', '-ar', '48000');
  }

  if (opts.stripMetadata) args.push('-map_metadata', '-1');
  args.push('-movflags', '+faststart', opts.outputName);
  return args;
}

/** Safe in-memory filename keeping the real extension for format probing. */
export function fallbackInputName(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  const ext = dot > 0 ? fileName.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '') : '';
  return `input.${ext || 'mp4'}`;
}
