import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  FileVideo,
  Loader2,
  Lock,
  RotateCcw,
  RotateCw,
  Scissors,
  Settings2,
  Trash2,
  Video,
  X,
  Zap,
} from 'lucide-react';
import { DropZone } from '../components/DropZone';
import { Highlights } from '../components/Highlights';
import { Guide } from '../components/Guide';
import { Chips, Field, NumberField, Select, ToggleRow } from '../components/controls';
import { CompareModal } from '../components/CompareModal';
import { toast } from '../lib/toast';
import { baseName, downloadBlob, formatBytes, formatDuration, savedPercent, toFa, uid } from '../lib/format';
import { makeZip } from '../lib/zip';
import { loadSettings, saveSettings } from '../lib/persist';
import {
  CancelledError,
  DEFAULT_VIDEO_SETTINGS,
  FORMAT_LABELS,
  QUALITY_PRESETS,
  RESOLUTIONS,
  compressVideo,
  detectCapabilities,
  hasWebCodecs,
  isVideoFile,
  outputExtension,
  probeVideo,
  videoThumbnail,
  type Capabilities,
  type OutputFormat,
  type Resolution,
  type VideoInfo,
  type VideoSettings,
} from './video/engine';

const STORAGE_KEY = 'ember-video-settings-v1';
const FORMAT_VALUES: OutputFormat[] = ['mp4', 'webm', 'hevc', 'av1'];
const RESOLUTION_VALUES: Resolution[] = ['original', '2160', '1440', '1080', '720', '480', '360'];
const FPS_VALUES: VideoSettings['maxFps'][] = [0, 30, 24, 15];
const AUDIO_VALUES: VideoSettings['audio'][] = ['aac', 'opus', 'none'];
const AUDIO_BITRATES = [64, 96, 128, 192, 256, 320];
const TARGET_MIN = 0.1;
const TARGET_MAX = 2000;

/** Clamp stored settings so an old or edited localStorage value cannot break the panel. */
function repairVideoSettings(value: VideoSettings): VideoSettings {
  const targetMB =
    typeof value.targetMB === 'number' && Number.isFinite(value.targetMB)
      ? value.targetMB >= TARGET_MIN && value.targetMB <= TARGET_MAX
        ? Math.round(value.targetMB * 10) / 10
        : null
      : null;
  return {
    quality: QUALITY_PRESETS.some((q) => q.value === value.quality) ? value.quality : DEFAULT_VIDEO_SETTINGS.quality,
    format: FORMAT_VALUES.includes(value.format) ? value.format : DEFAULT_VIDEO_SETTINGS.format,
    resolution: RESOLUTION_VALUES.includes(value.resolution) ? value.resolution : DEFAULT_VIDEO_SETTINGS.resolution,
    targetMB,
    maxFps: FPS_VALUES.includes(value.maxFps) ? value.maxFps : DEFAULT_VIDEO_SETTINGS.maxFps,
    audio: AUDIO_VALUES.includes(value.audio) ? value.audio : DEFAULT_VIDEO_SETTINGS.audio,
    audioBitrate: AUDIO_BITRATES.includes(value.audioBitrate) ? value.audioBitrate : DEFAULT_VIDEO_SETTINGS.audioBitrate,
    stripMetadata: value.stripMetadata !== false,
  };
}
const TARGET_PRESETS = [
  { label: 'دیسکورد ۲۰MB', value: 20 },
  { label: 'ایمیل ۲۵MB', value: 25 },
  { label: 'واتساپ ۱۶MB', value: 16 },
  { label: 'تلگرام ۱۰MB', value: 10 },
];

type JobStatus = 'ready' | 'running' | 'done' | 'error' | 'cancelled';

interface Job {
  id: string;
  file: File;
  url: string;
  thumb: string | null;
  info?: VideoInfo;
  status: JobStatus;
  percent: number;
  error?: string;
  result?: {
    blob: Blob;
    url: string;
    width: number;
    height: number;
    /** Output length after a cut; the card must not show the source length. */
    duration: number;
    fits?: boolean;
    scaledDown?: boolean;
    /** Size target the file was made for; the settings panel can change later. */
    targetMB: number | null;
    format: OutputFormat;
    /** The browser refused the chosen codec, so this describes what changed. */
    note?: string;
  };
  trimStart?: number;
  trimEnd?: number;
  rotate: 0 | 90 | 180 | 270;
  expanded?: boolean;
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : 'فشرده‌سازی ناموفق بود.';
  if (/Unsupported codec type/i.test(message)) {
    return 'این مرورگر کدک صدای انتخاب‌شده را ندارد. گزینهٔ «بدون صدا» را بزن یا فرمت WebM (Opus) را امتحان کن.';
  }
  if (/encode|encoder|not supported|unsupported/i.test(message)) {
    return 'مرورگر یا سخت‌افزار شما از این کدک پشتیبانی نمی‌کند. فرمت WebM (VP9) را امتحان کنید.';
  }
  if (/exceeded maximum size|ArrayBuffer/i.test(message)) {
    return 'حجم خروجی از حد مرورگر بیشتر شد. رزولوشن یا حجم هدف را کمتر کنید.';
  }
  return message;
}

export default function VideoTool() {
  const [settings, setSettings] = useState<VideoSettings>(() =>
    loadSettings(STORAGE_KEY, DEFAULT_VIDEO_SETTINGS, repairVideoSettings),
  );
  const [jobs, setJobs] = useState<Job[]>([]);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [running, setRunning] = useState(false);
  /** "Stop all" was pressed; the queue must not start the next file. */
  const [stopping, setStopping] = useState(false);
  const [compareId, setCompareId] = useState<string | null>(null);

  const abortRef = useRef(new Map<string, AbortController>());
  /** Set by "stop all", so the loop breaks instead of starting the next file. */
  const stopAllRef = useRef(false);
  /** Files the user removed or cleared, so a running queue can skip them. */
  const droppedRef = useRef<Set<string>>(new Set());
  /** Bumped by a clear, so an old queue stays quiet at the end. */
  const generationRef = useRef(0);
  const settingsRef = useRef(settings);
  const capsRef = useRef<Capabilities | null>(null);
  const filesRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    settingsRef.current = settings;
    saveSettings(STORAGE_KEY, settings);
  }, [settings]);

  useEffect(() => {
    const controllers = abortRef.current;
    return () => {
      for (const c of controllers.values()) c.abort();
    };
  }, []);

  useEffect(() => {
    if (!hasWebCodecs()) {
      setCaps({ supported: false, formats: [], hardware: false, audio: { aac: false, opus: false } });
      return;
    }
    let alive = true;
    detectCapabilities()
      .then((result) => {
        if (!alive) return;
        capsRef.current = result;
        setCaps(result);
        if (!result.supported) return;
        setSettings((s) => {
          const format = result.formats.includes(s.format) ? s.format : result.formats[0];
          let audio = s.audio;
          if (format === 'webm') {
            if (!result.audio.opus) audio = 'none';
            else if (audio === 'aac') audio = 'opus';
          } else if (!result.audio.aac && audio === 'aac') {
            audio = 'none';
          }
          return { ...s, format, audio };
        });
      })
      .catch(() => alive && setCaps({ supported: false, formats: [], hardware: false, audio: { aac: false, opus: false } }));
    return () => {
      alive = false;
    };
  }, []);

  function update(id: string, patch: Partial<Job>) {
    setJobs((prev) => prev.map((job) => (job.id === id ? { ...job, ...patch } : job)));
  }

  /**
   * A cut or rotation change makes a finished result wrong, but the run button
   * only counts pending files. Drop the stale result and put the file back in
   * line, so the new cut really runs.
   */
  function patchGeometry(id: string, patch: Partial<Job>) {
    const target = jobs.find((job) => job.id === id);
    const stale = Boolean(target && target.status === 'done' && target.result);
    if (stale && target?.result) URL.revokeObjectURL(target.result.url);
    if (stale && compareId === id) setCompareId(null);
    setJobs((prev) =>
      prev.map((job) =>
        job.id === id
          ? { ...job, ...patch, ...(stale ? { status: 'ready' as JobStatus, percent: 0, result: undefined } : {}) }
          : job,
      ),
    );
    if (stale) toast.info('برش یا چرخش عوض شد؛ برای ساختن خروجی تازه «فشرده‌سازی» را بزن.');
  }

  async function addFiles(files: File[]) {
    const accepted = files.filter(isVideoFile);
    const rejected = files.length - accepted.length;
    if (rejected > 0) toast.err(`${rejected} فایل پشتیبانی نمی‌شود. فقط MP4، WebM، MOV و MKV.`);
    if (accepted.length === 0) return;

    const created: Job[] = accepted.map((file) => ({
      id: uid(),
      file,
      url: URL.createObjectURL(file),
      thumb: null,
      status: 'ready',
      percent: 0,
      rotate: 0,
    }));
    setJobs((prev) => [...prev, ...created]);

    for (const job of created) {
      probeVideo(job.file)
        .then((info) => update(job.id, { info }))
        .catch(() => {
          /* the error surfaces when compression starts */
        });
      videoThumbnail(job.file).then((thumb) => {
        if (thumb) update(job.id, { thumb });
      });
    }
  }

  function patchSettings(patch: Partial<VideoSettings>) {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      if (patch.format) {
        // This browser may lack the encoder of the new container. Never select
        // a codec the panel does not offer; fall back to silence instead.
        const wanted: VideoSettings['audio'] = patch.format === 'webm' ? 'opus' : 'aac';
        const ready = wanted === 'opus' ? capsRef.current?.audio.opus : capsRef.current?.audio.aac;
        if (next.audio !== 'none') next.audio = ready ? wanted : 'none';
      }
      return next;
    });
  }

  function pendingJobs(): Job[] {
    return jobs.filter((job) => job.status === 'ready' || job.status === 'cancelled' || job.status === 'error');
  }

  /** Codec failures are recoverable: the browser cannot encode the chosen stream. */
  function isCodecError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : '';
    return /codec|encoder|encode|not supported|unsupported/i.test(message);
  }

  async function encodeWithFallback(
    job: Job,
    info: VideoInfo,
    signal: AbortSignal,
  ): Promise<{ result: Awaited<ReturnType<typeof compressVideo>>; settings: VideoSettings; note?: string }> {
    const base = settingsRef.current;

    const webmReady = base.format !== 'webm' && Boolean(capsRef.current?.formats.includes('webm'));
    const canOpus = Boolean(capsRef.current?.audio.opus);

    const attempts: { settings: VideoSettings; note?: string }[] = [
      { settings: base },
      // Second try: keep the sound by moving to WebM + Opus.
      ...(webmReady && canOpus && base.audio !== 'none'
        ? [
            {
              settings: { ...base, format: 'webm' as OutputFormat, audio: 'opus' as const },
              note: 'صدا با Opus در WebM ذخیره شد؛ این مرورگر AAC را کدگذاری نمی‌کند.',
            },
          ]
        : []),
      // Third try: drop the audio track, MP4 video alone is almost always fine.
      ...(base.audio !== 'none'
        ? [{ settings: { ...base, audio: 'none' as const }, note: 'بدون صدا — این مرورگر کدک صدا را کدگذاری نمی‌کند.' }]
        : []),
      // Last try: switch container/codec when the video codec itself is refused.
      ...(webmReady
        ? [
            {
              settings: { ...base, format: 'webm' as OutputFormat, audio: 'none' as const },
              note: 'به WebM (VP9) تبدیل شد؛ این مرورگر MP4 را نپذیرفت.',
            },
          ]
        : []),
    ];

    let lastError: unknown = new Error('فشرده‌سازی ناموفق بود.');
    for (let i = 0; i < attempts.length; i++) {
      const attempt = attempts[i];
      if (signal.aborted) throw new CancelledError();
      try {
        const result = await compressVideo(
          job.file,
          info,
          attempt.settings,
          (progress) => update(job.id, { percent: progress.percent }),
          signal,
          { trimStart: job.trimStart, trimEnd: job.trimEnd, rotate: job.rotate },
        );
        return { result, settings: attempt.settings, note: attempt.note };
      } catch (error) {
        if (error instanceof CancelledError || signal.aborted) throw error;
        lastError = error;
        if (!isCodecError(error)) throw error;
      }
    }
    throw lastError;
  }

  async function startAll() {
    if (running) return;
    // No WebCodecs is not a dead end any more: compressVideo falls back to
    // ffmpeg.wasm, which decodes and encodes by itself.
    const queue = pendingJobs();
    if (queue.length === 0) {
      toast.info('ویدیویی برای فشرده‌سازی نیست.');
      return;
    }

    setRunning(true);
    stopAllRef.current = false;
    const generation = generationRef.current;
    const summary = { done: 0, saved: 0, before: 0 };
    for (const queued of queue) {
      // "Stop all" was pressed while the last file ran: leave the rest alone.
      if (stopAllRef.current) break;
      // The user cleared or removed this file; do not start it.
      if (droppedRef.current.has(queued.id)) continue;
      // An impossible cut would otherwise be ignored and the whole video encoded.
      if (queued.trimStart !== undefined && queued.trimEnd !== undefined && queued.trimEnd <= queued.trimStart) {
        update(queued.id, { status: 'error', percent: 0, error: 'پایان برش باید بعد از شروع باشد.' });
        continue;
      }
      const controller = new AbortController();
      abortRef.current.set(queued.id, controller);
      update(queued.id, { status: 'running', percent: 0, error: undefined, result: undefined });

      try {
        let info = queued.info;
        if (!info || !info.width) {
          info = await probeVideo(queued.file);
          update(queued.id, { info });
        }
        // A cut that starts after the end would silently encode the whole video.
        if (queued.trimStart !== undefined && info.duration > 0 && queued.trimStart >= info.duration) {
          update(queued.id, {
            status: 'error',
            percent: 0,
            error: `شروع برش از طول ویدیو (${formatDuration(info.duration)}) بیشتر است.`,
          });
          continue;
        }
        const { result, settings: used, note: attemptNote } = await encodeWithFallback(
          queued,
          info,
          controller.signal,
        );
        // The file left the list while it was encoding; drop the result.
        if (droppedRef.current.has(queued.id)) continue;
        const url = URL.createObjectURL(result.blob);
        const note = result.usedFallback
          ? 'کدک این ویدیو را مرورگر نمی‌خواند؛ با FFmpeg به MP4 (H.264) تبدیل شد.'
          : attemptNote;
        if (note) toast.info(note);
        summary.done++;
        summary.before += queued.file.size;
        summary.saved += Math.max(0, queued.file.size - result.blob.size);
        update(queued.id, {
          status: 'done',
          percent: 100,
          result: {
            blob: result.blob,
            url,
            width: result.width,
            height: result.height,
            duration: result.duration,
            fits: result.fits,
            scaledDown: result.scaledDown,
            targetMB: used.targetMB ?? null,
            format: result.format ?? used.format,
            note,
          },
        });
      } catch (error) {
        if (error instanceof CancelledError || controller.signal.aborted) {
          update(queued.id, { status: 'cancelled', percent: 0 });
        } else {
          update(queued.id, { status: 'error', error: errorText(error), percent: 0 });
        }
      } finally {
        abortRef.current.delete(queued.id);
      }
    }
    setRunning(false);
    setStopping(false);
    if (stopAllRef.current && generationRef.current === generation) {
      toast.info('صف متوقف شد.');
    } else if (summary.done > 0 && generationRef.current === generation) {
      const percent = savedPercent(summary.before, summary.before - summary.saved);
      toast.ok(
        `${toFa(summary.done)} ویدیو آماده شد؛ ${formatBytes(summary.saved)} کمتر (${toFa(percent)}٪ صرفه‌جویی).`,
      );
    }
  }

  function cancelJob(id: string) {
    abortRef.current.get(id)?.abort();
  }

  function removeJob(id: string) {
    droppedRef.current.add(id);
    abortRef.current.get(id)?.abort();
    setJobs((prev) => {
      const job = prev.find((j) => j.id === id);
      if (job) {
        URL.revokeObjectURL(job.url);
        if (job.result) URL.revokeObjectURL(job.result.url);
      }
      return prev.filter((j) => j.id !== id);
    });
  }

  function clearAll() {
    const busy = running || abortRef.current.size > 0;
    generationRef.current++;
    for (const c of abortRef.current.values()) c.abort();
    for (const job of jobs) {
      droppedRef.current.add(job.id);
      URL.revokeObjectURL(job.url);
      if (job.result) URL.revokeObjectURL(job.result.url);
    }
    setJobs([]);
    if (busy) toast.info('فشرده‌سازی متوقف شد.');
  }

  function downloadJob(job: Job) {
    if (!job.result) return;
    const name = `${baseName(job.file.name)}-ember.${outputExtension(job.result.format)}`;
    downloadBlob(job.result.blob, name);
  }

  async function downloadAll() {
    const done = jobs.filter((j) => j.status === 'done' && j.result);
    if (done.length === 0) return;
    if (done.length === 1) return downloadJob(done[0]);
    const entries = done.map((job) => ({
      name: `${baseName(job.file.name)}-ember.${outputExtension(job.result!.format)}`,
      data: job.result!.blob,
    }));
    try {
      const zip = await makeZip(entries, 'ember-videos');
      downloadBlob(zip, 'ember-videos.zip');
      toast.ok(`${toFa(done.length)} ویدیو در یک فایل ZIP دانلود شد.`);
    } catch {
      toast.err('ساخت فایل ZIP ناموفق بود. ویدیوها را تکی دانلود کن.');
    }
  }

  const doneJobs = jobs.filter((j) => j.status === 'done' && j.result);
  const totalSaved = doneJobs.reduce((sum, j) => sum + Math.max(0, j.file.size - j.result!.blob.size), 0);
  const totalBefore = doneJobs.reduce((sum, j) => sum + j.file.size, 0);
  const toRun = pendingJobs().length;
  const compareJob = jobs.find((j) => j.id === compareId && j.result);
  const hasFiles = jobs.length > 0;

  const settingsPanel = (
    <div className="panel settings">
      <div className="panel-head">
        <div className="panel-title">
          <Settings2 size={16} /> تنظیمات فشرده‌سازی
        </div>
        <div className="settings-head-actions">
          <span className="saved-pip" key={JSON.stringify(settings)} title="تنظیمات خودکار در این مرورگر ذخیره می‌شود">
            <CheckCircle2 size={11} /> ذخیره شد
          </span>
          <button
            type="button"
            className="btn btn-icon"
            title="بازگرداندن تنظیمات به حالت پیش‌فرض"
            aria-label="بازگرداندن تنظیمات به حالت پیش‌فرض"
            onClick={() => {
              setSettings((current) => ({ ...DEFAULT_VIDEO_SETTINGS, format: current.format, audio: current.audio }));
              toast.info('تنظیمات به حالت پیش‌فرض برگشت. فرمت و صدا با توجه به مرورگر تو انتخاب شد.');
            }}
          >
            <RotateCcw size={14} />
          </button>
        </div>
      </div>
      <div className="panel-body">
        <Field
          label="کیفیت"
          value={QUALITY_PRESETS.find((q) => q.value === settings.quality)?.label}
          hint={
            settings.targetMB
              ? 'با تعیین حجم هدف، بیت‌ریت خودکار حساب می‌شود و این گزینه کنار می‌رود.'
              : QUALITY_PRESETS.find((q) => q.value === settings.quality)?.desc
          }
        >
          <Chips
            className="grid-3"
            options={QUALITY_PRESETS.map((q) => ({ value: q.value, label: q.label, title: q.desc }))}
            value={settings.quality}
            onChange={(quality) => patchSettings({ quality })}
          />
        </Field>

        <Field
          label="فرمت خروجی"
          hint={
            settings.format === 'webm'
              ? 'VP9 + Opus — کوچک‌تر و مناسب وب، ولی برخی برنامه‌های قدیمی آن را باز نمی‌کنند.'
              : settings.format === 'mp4'
                ? 'H.264 + AAC — سازگار با همهٔ دستگاه‌ها و شبکه‌های اجتماعی.'
                : settings.format === 'hevc'
                  ? 'H.265 — حجم کمتر با همان کیفیت، اما فقط روی دستگاه‌های جدید و با شتاب سخت‌افزاری.'
                  : 'AV1 — جدیدترین کدک و کم‌حجم‌ترین، اما کدگذاری آن کندتر است.'
          }
        >
          <Select
            label="فرمت خروجی"
            value={settings.format}
            onChange={(format) => patchSettings({ format })}
            options={(caps?.formats.length ? caps.formats : (['mp4'] as OutputFormat[])).map((format) => ({
              value: format,
              label: FORMAT_LABELS[format],
            }))}
          />
        </Field>

        <Field
          label="رزولوشن"
          value={settings.resolution === 'original' ? 'بدون تغییر' : `${settings.resolution}p`}
          hint="بلندترین ضلع خروجی به این مقدار محدود می‌شود و ویدیوی کوچک‌تر بزرگ نمی‌شود. اگر حجم هدف بگذاری، رزولوشن در صورت نیاز خودکار هم کم می‌شود."
        >
          <Select
            label="رزولوشن"
            value={settings.resolution}
            onChange={(resolution) => patchSettings({ resolution })}
            options={RESOLUTIONS.map((r) => ({
              value: r.value,
              label: r.pixels ? `${r.label} (${toFa(r.pixels)})` : r.label,
            }))}
          />
        </Field>

        <Field label="حجم هدف" hint="خالی بگذار تا فقط با کیفیت و رزولوشن فشرده شود. با عدد، خروجی تا این حجم کوچک می‌شود؛ رزولوشن و بیت‌ریت خودکار کم می‌شوند.">
          <NumberField
            ariaLabel="حجم هدف به مگابایت"
            value={settings.targetMB}
            min={TARGET_MIN}
            max={TARGET_MAX}
            step={0.1}
            unit="MB"
            placeholder="بدون محدودیت"
            onChange={(targetMB) => patchSettings({ targetMB })}
          />
          <div className="chips" style={{ marginTop: 8 }}>
            {TARGET_PRESETS.map((preset) => (
              <button
                key={preset.value}
                type="button"
                className={`chip${settings.targetMB === preset.value ? ' active' : ''}`}
                aria-pressed={settings.targetMB === preset.value}
                onClick={() => patchSettings({ targetMB: settings.targetMB === preset.value ? null : preset.value })}
              >
                {preset.label}
              </button>
            ))}
          </div>
          {settings.targetMB !== null && settings.targetMB !== undefined && (
            <div className="field-note">
              خروجی تقریباً {toFa(settings.targetMB)} مگابایت می‌شود. اگر رسیدن به این حجم ممکن نباشد، نزدیک‌ترین
              حالت ساخته می‌شود و روی کارت فایل «به حجم هدف نرسید» می‌بینی.
            </div>
          )}
        </Field>

        <Field label="حداکثر فریم بر ثانیه" hint="کم‌کردن نرخ فریم بیشترین اثر را روی حجم دارد. برای ویدیوی معمولی ۳۰ کافی است؛ ۲۴ برای فیلم و ۱۵ برای آموزش و اسلاید.">
          <Chips
            options={[
              { value: 0 as const, label: 'اصلی' },
              { value: 30 as const, label: '۳۰' },
              { value: 24 as const, label: '۲۴' },
              { value: 15 as const, label: '۱۵' },
            ]}
            value={settings.maxFps}
            onChange={(maxFps) => patchSettings({ maxFps })}
          />
        </Field>

        <Field
          label="صدا"
          hint={
            caps && !caps.audio.aac && caps.audio.opus
              ? 'این مرورگر صدای AAC را کدگذاری نمی‌کند؛ Opus یا حالت بدون صدا را انتخاب کن.'
              : undefined
          }
        >
          <Chips
            options={[
              ...(settings.format === 'webm'
                ? caps?.audio.opus
                  ? [{ value: 'opus' as const, label: 'Opus' }]
                  : []
                : caps?.audio.aac
                  ? [{ value: 'aac' as const, label: 'AAC' }]
                  : []),
              { value: 'none' as const, label: 'بدون صدا' },
            ]}
            value={settings.audio}
            onChange={(audio) => patchSettings({ audio })}
          />
          {settings.audio === 'none' && caps && settings.format !== 'webm' && !caps.audio.aac && (
            <div className="field-note">
              این مرورگر صدای AAC را کدگذاری نمی‌کند، پس خروجی MP4 بدون صدا ساخته می‌شود. اگر صدا لازم داری، فرمت
              WebM (Opus) را انتخاب کن.
            </div>
          )}
          {settings.audio !== 'none' && (
            <div style={{ marginTop: 10 }}>
              <div className="field-label" style={{ marginBottom: 6 }}>
                <span style={{ fontSize: 12 }}>کیفیت صدا</span>
                <span className="field-value">{toFa(settings.audioBitrate)} kbps</span>
              </div>
              <Select
                label="بیتریت صدا"
                value={settings.audioBitrate}
                onChange={(audioBitrate) => patchSettings({ audioBitrate })}
                options={AUDIO_BITRATES.map((v) => ({ value: v, label: `${toFa(v)} kbps` }))}
              />
              <div className="field-hint">۹۶ برای گفتار و پادکست، ۱۲۸ برای بیشتر ویدیوها، ۱۹۲ برای موسیقی.</div>
            </div>
          )}
        </Field>

        <ToggleRow
          label="حذف متادیتا"
          hint={
            settings.stripMetadata
              ? 'اطلاعات دوربین، زمان و موقعیت مکانی پاک می‌شود.'
              : 'عنوان، توضیح و تاریخ ساخت اصلی ویدیو در خروجی می‌ماند.'
          }
          checked={settings.stripMetadata}
          onChange={(stripMetadata) => patchSettings({ stripMetadata })}
        />
      </div>
      <div className="settings-footer">
        <button
          type="button"
          className="btn btn-primary btn-lg"
          disabled={!hasFiles || running || toRun === 0}
          onClick={startAll}
        >
          {running ? <Loader2 size={17} className="spin" /> : <Video size={17} />}
          {running ? 'در حال فشرده‌سازی…' : `فشرده‌سازی ${toRun > 0 ? `(${toFa(toRun)})` : ''}`}
        </button>
        {!hasFiles && <div className="field-hint footer-hint">اول یک ویدیو اضافه کن تا این دکمه فعال شود.</div>}
        {running && (
          <button
            type="button"
            className="btn btn-lg"
            style={{ marginTop: 8 }}
            disabled={stopping}
            onClick={() => {
              stopAllRef.current = true;
              setStopping(true);
              for (const c of abortRef.current.values()) c.abort();
            }}
          >
            {stopping ? <Loader2 size={16} className="spin" /> : <X size={16} />}
            {stopping ? 'در حال توقف…' : 'توقف همه'}
          </button>
        )}
      </div>
    </div>
  );

  const filesPanel = (
    <div className="panel">
      <div className="panel-head">
        <div className="panel-title">
          <FileVideo size={16} /> فایل‌ها
          <span className="count" key={jobs.length}>
            {toFa(jobs.length)}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          {doneJobs.length > 0 && (
            <button type="button" className="btn btn-sm" onClick={downloadAll}>
              <Download size={14} /> دانلود همه ({toFa(doneJobs.length)})
            </button>
          )}
          <button type="button" className="btn btn-sm" onClick={() => filesRef.current?.click()}>
            + افزودن
          </button>
          <button type="button" className="btn btn-icon btn-danger" title="پاک کردن همه" onClick={clearAll}>
            <Trash2 size={15} />
          </button>
          <input
            ref={filesRef}
            type="file"
            hidden
            multiple
            accept="video/mp4,video/webm,video/quicktime,video/x-matroska,.mp4,.m4v,.mov,.webm,.mkv"
            onChange={(e) => {
              if (e.target.files) addFiles(Array.from(e.target.files));
              e.target.value = '';
            }}
          />
        </div>
      </div>

      <div className="panel-body tight">
        {doneJobs.length > 0 && (
          <div className="stats" key={doneJobs.length} style={{ margin: '4px 6px 12px' }}>
            <div className="stat">
              <strong>{toFa(doneJobs.length)}</strong> از {toFa(jobs.length)} فشرده شد
            </div>
            <div className="stat">
              صرفه‌جویی: <strong className="green">{formatBytes(totalSaved)}</strong>
            </div>
            <div className="stat">
              <strong className="orange">-{toFa(savedPercent(totalBefore, totalBefore - totalSaved))}٪</strong>
            </div>
          </div>
        )}

        <div className="job-list">
          {jobs.map((job) => {
            const done = job.status === 'done' && job.result;
            const saved = done ? savedPercent(job.file.size, job.result!.blob.size) : 0;
            const ext = job.file.name.split('.').pop()?.toUpperCase() ?? 'VIDEO';
            // The chosen cut, so its length is known before the run starts.
            const cutFrom = Math.max(0, job.trimStart ?? 0);
            const cutTo = Math.min(job.trimEnd ?? job.info?.duration ?? 0, job.info?.duration ?? 0);
            const cutLength = cutTo > cutFrom ? cutTo - cutFrom : 0;
            return (
              <div
                key={job.id}
                className={`job${job.status === 'done' ? ' done' : ''}${job.status === 'error' ? ' failed' : ''}`}
              >
                <button
                  type="button"
                  className="job-thumb"
                  title={done ? 'مقایسه' : undefined}
                  aria-label={done ? `مقایسه قبل و بعد: ${job.file.name}` : `پیش‌نمایش: ${job.file.name}`}
                  onClick={() => done && setCompareId(job.id)}
                  style={{ cursor: done ? 'pointer' : 'default' }}
                >
                  {job.thumb ? <img src={job.thumb} alt="" /> : <Video size={22} />}
                  <span className="kind">{ext}</span>
                </button>

                <div className="job-main">
                  <div className="job-name" title={job.file.name}>
                    {job.file.name}
                  </div>
                  <div className="meta-row">
                    <span className="size">{formatBytes(job.file.size)}</span>
                    {job.info && <span className="num">{formatDuration(job.info.duration)}</span>}
                    {job.info && job.info.width > 0 && (
                      <span className="num">
                        {toFa(job.info.width)}×{toFa(job.info.height)}
                      </span>
                    )}
                    {done && (
                      <>
                        <span>→</span>
                        <span className="size">{formatBytes(job.result!.blob.size)}</span>
                        {job.result!.duration > 0 &&
                          job.info &&
                          Math.abs(job.result!.duration - job.info.duration) > 0.5 && (
                            <span className="num" title="طول خروجی">
                              {formatDuration(job.result!.duration)}
                            </span>
                          )}
                        {/* The engine plans the frame size; the card must show what came out. */}
                        {job.result!.width > 0 &&
                          (job.result!.width !== job.info?.width || job.result!.height !== job.info?.height) && (
                            <span className="num" title="ابعاد خروجی">
                              {toFa(job.result!.width)}×{toFa(job.result!.height)}
                            </span>
                          )}
                        {saved > 0 ? (
                          <span className="save">-{toFa(saved)}٪</span>
                        ) : (
                          <span className="warn">حجم کم نشد</span>
                        )}
                        <span className="badge">{outputExtension(job.result!.format).toUpperCase()}</span>
                        {job.result!.fits === false ? (
                          <span className="warn">به حجم هدف نرسید</span>
                        ) : job.result!.targetMB ? (
                          <span className="save">زیر {toFa(job.result!.targetMB)}MB</span>
                        ) : null}
                        {job.result!.scaledDown && job.result!.targetMB ? (
                          <span className="badge wait" title="برای رسیدن به حجم هدف، ابعاد خودکار کم شد">
                            ابعاد خودکار کم شد
                          </span>
                        ) : null}
                        {job.result!.note && <span className="warn">{job.result!.note}</span>}
                      </>
                    )}
                  </div>

                  {job.status === 'running' && (
                    <>
                      <div className="progress">
                        <span style={{ width: `${Math.max(3, job.percent)}%` }} />
                      </div>
                      <div className="stage">
                        <Loader2 size={12} className="spin" /> در حال فشرده‌سازی… {toFa(job.percent)}٪
                      </div>
                    </>
                  )}
                  {job.status === 'error' && (
                    <div className="meta-row">
                      <span className="fail">
                        <AlertTriangle size={12} style={{ display: 'inline', verticalAlign: '-2px' }} /> {job.error}
                      </span>
                    </div>
                  )}
                  {job.status === 'cancelled' && (
                    <div className="meta-row">
                      <span className="warn">لغو شد — دوباره قابل اجراست</span>
                    </div>
                  )}

                  {job.expanded && job.status !== 'running' && (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: 8,
                        paddingTop: 6,
                        borderTop: '1px dashed var(--line)',
                        marginTop: 2,
                      }}
                    >
                      <Scissors size={13} style={{ color: 'var(--orange-2)' }} />
                      <label style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                        از
                        <input
                          className="input"
                          style={{ width: 64, marginInlineStart: 5, padding: '4px 7px' }}
                          type="number"
                          min={0}
                          max={job.info && job.info.duration > 0 ? job.info.duration : undefined}
                          step={0.1}
                          placeholder="۰"
                          value={job.trimStart ?? ''}
                          onChange={(e) =>
                            patchGeometry(job.id, {
                              trimStart: e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)),
                            })
                          }
                        />
                      </label>
                      <label style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                        تا
                        <input
                          className="input"
                          style={{ width: 64, marginInlineStart: 5, padding: '4px 7px' }}
                          type="number"
                          min={0}
                          max={job.info && job.info.duration > 0 ? job.info.duration : undefined}
                          step={0.1}
                          placeholder={job.info ? toFa(Math.round(job.info.duration)) : 'پایان'}
                          value={job.trimEnd ?? ''}
                          onChange={(e) =>
                            patchGeometry(job.id, {
                              trimEnd: e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)),
                            })
                          }
                        />
                      </label>
                      <span style={{ fontSize: 11, color: 'var(--dim)' }}>
                        ثانیه{job.info && job.info.duration > 0 ? ` · طول ویدیو ${formatDuration(job.info.duration)}` : ''}
                      </span>
                      {cutLength > 0.5 && (
                        <span className="num" style={{ fontSize: 11, color: 'var(--orange-2)' }}>
                          طول برش: {formatDuration(cutLength)}
                        </span>
                      )}
                      {job.trimEnd !== undefined && job.trimStart !== undefined && job.trimEnd <= job.trimStart && (
                        <span className="field-error" style={{ flexBasis: '100%', margin: 0 }}>
                          <AlertTriangle size={12} /> پایان باید بعد از شروع باشد.
                        </span>
                      )}
                      {job.info && job.info.duration > 0 && job.trimStart !== undefined && job.trimStart >= job.info.duration && (
                        <span className="field-error" style={{ flexBasis: '100%', margin: 0 }}>
                          <AlertTriangle size={12} /> شروع برش از طول ویدیو ({formatDuration(job.info.duration)}) بیشتر است.
                        </span>
                      )}
                      {job.info &&
                        job.info.duration > 0 &&
                        job.trimEnd !== undefined &&
                        job.trimEnd > job.info.duration &&
                        (job.trimStart === undefined || job.trimStart < job.info.duration) && (
                          <span style={{ flexBasis: '100%', fontSize: 11, color: 'var(--dim)' }}>
                            پایان برش به انتهای ویدیو ({formatDuration(job.info.duration)}) محدود می‌شود.
                          </span>
                        )}
                      <button
                        type="button"
                        className="chip"
                        onClick={() => patchGeometry(job.id, { rotate: ((job.rotate + 90) % 360) as Job['rotate'] })}
                      >
                        <RotateCw size={12} style={{ display: 'inline', verticalAlign: '-2px', marginInlineEnd: 4 }} />
                        چرخش {toFa(job.rotate)}°
                      </button>
                    </div>
                  )}
                </div>

                <div className="job-actions">
                  {done && (
                    <>
                      <button type="button" className="btn btn-icon" title="مقایسه" onClick={() => setCompareId(job.id)}>
                        <Eye size={16} />
                      </button>
                      <button type="button" className="btn btn-sm btn-primary" onClick={() => downloadJob(job)}>
                        <Download size={14} /> دانلود
                      </button>
                    </>
                  )}
                  {job.status === 'running' ? (
                    <button type="button" className="btn btn-icon btn-danger" title="لغو" onClick={() => cancelJob(job.id)}>
                      <X size={16} />
                    </button>
                  ) : (
                    // Keep the cut controls reachable after a run, so a finished
                    // file can be cut or turned without adding it again.
                    <button
                      type="button"
                      className="btn btn-icon"
                      title="برش و چرخش"
                      onClick={() => update(job.id, { expanded: !job.expanded })}
                    >
                      <Scissors size={15} />
                    </button>
                  )}
                  {done && (
                    <span className="badge ok">
                      <CheckCircle2 size={12} /> آماده
                    </span>
                  )}
                  <button type="button" className="btn btn-icon btn-danger" title="حذف" onClick={() => removeJob(job.id)}>
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div style={{ marginTop: 12 }}>
          <DropZone
            accept="video/mp4,video/webm,video/quicktime,video/x-matroska,.mp4,.m4v,.mov,.webm,.mkv"
            onFiles={addFiles}
            title="افزودن ویدیوی بیشتر"
            subtitle="فایل را اینجا رها کن"
            formats=""
            compact
          />
        </div>
      </div>
    </div>
  );

  return (
    <div>
      {caps && !caps.supported && (
        <div className="note" style={{ marginBottom: 16 }}>
          <AlertTriangle size={17} />
          <span>
            مرورگر شما از WebCodecs پشتیبانی نمی‌کند؛ فشرده‌سازی با <strong>FFmpeg</strong> داخل خود مرورگر انجام
            می‌شود و ممکن است کندتر باشد. خروجی MP4 (H.264) خواهد بود.
          </span>
        </div>
      )}

      <div className="workspace">
        <div>
          {hasFiles ? (
            filesPanel
          ) : (
            <>
              <DropZone
                accept="video/mp4,video/webm,video/quicktime,video/x-matroska,.mp4,.m4v,.mov,.webm,.mkv"
                onFiles={addFiles}
                title="ویدیو را اینجا رها کن"
                subtitle="MP4، WebM، MOV یا MKV — فشرده‌سازی روی دستگاه خودت، بدون آپلود و بدون واترمارک."
                formats="MP4 · WEBM · MOV · MKV · H.264 / H.265 / VP9 / AV1"
              />
              <Highlights
                items={[
                  { icon: Zap, title: 'شتاب سخت‌افزاری', text: 'کدگذاری با WebCodecs و GPU، بدون FFmpeg و بدون انتطار طولانی.' },
                  { icon: Scissors, title: 'برش و چرخش', text: 'قبل از فشرده‌سازی بخش دلخواه را برش بزن و بچرخان.' },
                  { icon: Lock, title: 'کاملاً خصوصی', text: 'فایل از دستگاه تو خارج نمی‌شود؛ حتی آفلاین هم کار می‌کند.' },
                ]}
              />
            </>
          )}

          <Guide
            steps={[
              'ویدیو را انتخاب کن یا اینجا رها کن؛ فایل از دستگاه تو بیرون نمی‌رود.',
              'تنظیمات را انتخاب کن؛ ساده‌ترین راه، گذاشتن «حجم هدف» است.',
              'فشرده‌سازی را بزن، نتیجه را مقایسه کن و دانلود کن.',
            ]}
            tips={[
              'حجم هدف بیشترین کمک را می‌کند: بیت‌ریت و رزولوشن خودکار حساب می‌شوند.',
              'برش بخش‌های اضافه قبل از فشرده‌سازی، بیشترین صرفه‌جویی را می‌دهد.',
              'اگر صدا لازم نیست، «بدون صدا» را بزن؛ چند درصد کوچک‌تر می‌شود.',
              'MP4 برای اشتراک‌گذاری مطمئن‌تر است؛ WebM معمولاً کوچک‌تر می‌شود.',
              'برای ویدیوی خیلی بزرگ، مرورگر به حافظهٔ زیادی نیاز دارد؛ فایل‌ها را جدا فشرده کن.',
            ]}
          />
        </div>
        {settingsPanel}
      </div>

      {compareJob && compareJob.result && (
        <CompareModal
          kind="video"
          title={`مقایسه — ${compareJob.file.name}`}
          before={{ url: compareJob.url, label: 'اصلی', size: compareJob.file.size }}
          after={{ url: compareJob.result.url, label: 'فشرده‌شده', size: compareJob.result.blob.size }}
          onClose={() => setCompareId(null)}
        />
      )}
    </div>
  );
}
