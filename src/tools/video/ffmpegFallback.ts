import type { FFmpeg } from '@ffmpeg/ffmpeg';
import { buildFfmpegArgs, fallbackInputName, type FfmpegFallbackOptions } from './ffmpegArgs';

/**
 * ffmpeg.wasm fallback for videos the browser cannot decode (HEVC, AV1,
 * VP9 in MKV/MOV, ...). Uses the single-thread @ffmpeg/core build, which
 * needs no SharedArrayBuffer and no COOP/COEP headers, so it works on
 * GitHub Pages. Everything is lazy-loaded: the ~31 MB core is only fetched
 * when a file actually needs this path, and the instance is reused for the
 * rest of the queue.
 */

let instance: FFmpeg | null = null;
let loading: Promise<FFmpeg> | null = null;

async function loadFfmpeg(onProgress: (percent: number) => void): Promise<FFmpeg> {
  if (instance?.loaded) return instance;
  if (!loading) {
    loading = (async () => {
      const [{ FFmpeg }, core, wasm] = await Promise.all([
        import('@ffmpeg/ffmpeg'),
        import('@ffmpeg/core?url'),
        import('@ffmpeg/core/wasm?url'),
      ]);
      const ffmpeg = new FFmpeg();
      onProgress(2);
      await ffmpeg.load({ coreURL: core.default, wasmURL: wasm.default });
      instance = ffmpeg;
      return ffmpeg;
    })().catch((error) => {
      loading = null;
      throw error;
    });
  }
  return loading;
}

export async function transcodeWithFfmpeg(
  file: File,
  opts: Omit<FfmpegFallbackOptions, 'inputName' | 'outputName'>,
  onProgress: (percent: number) => void,
  signal: AbortSignal,
): Promise<Blob> {
  const ffmpeg = await loadFfmpeg(onProgress);
  if (signal.aborted) throw cancelled();

  const inputName = fallbackInputName(file.name);
  const outputName = 'output.mp4';
  const logTail: string[] = [];
  const onLog = ({ message }: { message: string }) => {
    logTail.push(message);
    if (logTail.length > 12) logTail.shift();
  };
  const onFfmpegProgress = ({ progress }: { progress: number }) => {
    if (Number.isFinite(progress)) {
      onProgress(Math.max(3, Math.min(99, Math.round(progress * 100))));
    }
  };
  const onAbort = () => {
    // Terminating kills the worker; the next job reloads a fresh core.
    ffmpeg.terminate();
    if (instance === ffmpeg) instance = null;
    loading = null;
  };

  ffmpeg.on('log', onLog);
  ffmpeg.on('progress', onFfmpegProgress);
  signal.addEventListener('abort', onAbort, { once: true });

  try {
    const { fetchFile } = await import('@ffmpeg/util');
    await ffmpeg.writeFile(inputName, await fetchFile(file));
    if (signal.aborted) throw cancelled();

    const code = await ffmpeg.exec(buildFfmpegArgs({ ...opts, inputName, outputName }));
    if (signal.aborted) throw cancelled();
    if (code !== 0) {
      throw new Error(
        `تبدیل این ویدیو با FFmpeg هم ناموفق بود.${logTail.length ? ` (${logTail[logTail.length - 1]})` : ''}`,
      );
    }

    const data = await ffmpeg.readFile(outputName);
    if (typeof data === 'string' || data.length === 0) {
      throw new Error('خروجی ساخته نشد. حجم هدف یا رزولوشن را کم کنید.');
    }
    onProgress(100);
    return new Blob([data.buffer as ArrayBuffer], { type: 'video/mp4' });
  } catch (error) {
    if (signal.aborted) throw cancelled();
    throw error;
  } finally {
    signal.removeEventListener('abort', onAbort);
    ffmpeg.off('log', onLog);
    ffmpeg.off('progress', onFfmpegProgress);
    // Best-effort cleanup; after terminate() these simply reject.
    void ffmpeg.deleteFile(inputName).catch(() => {});
    void ffmpeg.deleteFile(outputName).catch(() => {});
  }
}

function cancelled(): Error {
  const error = new Error('cancelled');
  error.name = 'CancelledError';
  return error;
}
