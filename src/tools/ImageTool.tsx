import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  Image as ImageIcon,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Trash2,
  Zap,
} from 'lucide-react';
import { DropZone } from '../components/DropZone';
import { Highlights } from '../components/Highlights';
import { Guide } from '../components/Guide';
import { Chips, Field, NumberField, Slider } from '../components/controls';
import { CompareModal } from '../components/CompareModal';
import { toast } from '../lib/toast';
import { baseName, clamp, downloadBlob, formatBytes, savedPercent, toFa, uid } from '../lib/format';
import { makeZip } from '../lib/zip';
import { loadSettings, saveSettings } from '../lib/persist';
import {
  DEFAULT_IMAGE_SETTINGS,
  IMAGE_QUALITY_PRESETS,
  compressImage,
  isImageFile,
  outputExtension,
  type ImageFormat,
  type ImageSettings,
} from './image/engine';

const STORAGE_KEY = 'ember-image-settings-v1';
const FORMAT_VALUES: ImageFormat[] = ['auto', 'jpeg', 'webp', 'png'];
const MAX_SIDE_MIN = 64;
const MAX_SIDE_MAX = 10000;

/** Keep stored values inside the ranges the panel offers. */
function repairImageSettings(value: ImageSettings): ImageSettings {
  const quality = Number.isFinite(value.quality) ? clamp(Math.round(value.quality / 5) * 5, 10, 100) : 80;
  const side = (raw: number) =>
    Number.isFinite(raw) && raw >= MAX_SIDE_MIN && raw <= MAX_SIDE_MAX ? Math.round(raw) : 0;
  // The panel keeps both sides equal. A stored value with only one side set
  // would resize the picture while the panel still says "بدون تغییر".
  const width = side(value.maxWidth);
  return {
    quality,
    format: FORMAT_VALUES.includes(value.format) ? value.format : 'auto',
    maxWidth: width,
    maxHeight: width === 0 ? 0 : side(value.maxHeight ?? width) || width,
  };
}

const PRESETS = [
  { value: 0, label: 'اصلی' },
  { value: 2560, label: '۲۵۶۰' },
  { value: 1920, label: '۱۹۲۰' },
  { value: 1280, label: '۱۲۸۰' },
  { value: 800, label: '۸۰۰' },
  { value: 640, label: '۶۴۰' },
];

interface Job {
  id: string;
  file: File;
  url: string;
  status: 'ready' | 'running' | 'done' | 'error';
  percent: number;
  error?: string;
  result?: {
    blob: Blob;
    url: string;
    width: number;
    height: number;
    mime: string;
    keptOriginal: boolean;
    keptReason?: 'gif' | 'apng' | 'smaller';
    gifFrames?: number;
    apngFrames?: number;
  };
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : 'فشرده‌سازی ناموفق بود.';
  if (/createImageBitmap|decode|source image/i.test(message)) return 'این تصویر خوانده نشد. فایل سالم است؟';
  return message;
}

/** Why a file came back unchanged, in words that name the frame count. */
function keptText(result: NonNullable<Job['result']>): string {
  if (result.keptReason === 'gif') {
    return result.gifFrames && result.gifFrames > 1
      ? `GIF متحرک (${toFa(result.gifFrames)} فریم) دست‌نخورده ماند`
      : 'GIF دست‌نخورده ماند';
  }
  if (result.keptReason === 'apng') {
    return result.apngFrames && result.apngFrames > 1
      ? `APNG متحرک (${toFa(result.apngFrames)} فریم) دست‌نخورده ماند`
      : 'APNG دست‌نخورده ماند';
  }
  return 'فایل اصلی کوچک‌تر بود؛ اصل حفظ شد';
}

export default function ImageTool() {
  const [settings, setSettings] = useState<ImageSettings>(() =>
    loadSettings(STORAGE_KEY, DEFAULT_IMAGE_SETTINGS, repairImageSettings),
  );
  const [jobs, setJobs] = useState<Job[]>([]);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [autoApplied, setAutoApplied] = useState(false);

  const settingsRef = useRef(settings);
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const filesRef = useRef<HTMLInputElement>(null);
  /** Files the user removed or cleared, so a running queue can skip them. */
  const droppedRef = useRef<Set<string>>(new Set());
  /** Bumped by a clear or re-apply, so a stale queue never publishes results. */
  const generationRef = useRef(0);
  /** Live result object URL per job, so an overwritten result is revoked. */
  const resultUrlsRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    settingsRef.current = settings;
    saveSettings(STORAGE_KEY, settings);
  }, [settings]);

  // Ctrl/Cmd+V drops a copied screenshot straight into the queue, but only
  // while this tool is the visible one.
  useEffect(() => {
    function onPaste(event: ClipboardEvent) {
      const panel = document.getElementById('tool-image');
      if (!panel || (panel as HTMLElement).style.display === 'none') return;
      const pasted = Array.from(event.clipboardData?.files ?? []);
      if (pasted.length === 0) return;
      event.preventDefault();
      addFiles(pasted);
    }
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function update(id: string, patch: Partial<Job>) {
    setJobs((prev) => prev.map((job) => (job.id === id ? { ...job, ...patch } : job)));
  }

  function queue(list: Job[]) {
    // Capture the generation now, not when the chain reaches this batch: a
    // re-apply or clear in between must make this batch stale.
    const generation = generationRef.current;
    const isStale = () => generationRef.current !== generation;
    chainRef.current = chainRef.current.then(async () => {
      const summary = { done: 0, saved: 0, before: 0 };
      for (const job of list) {
        if (droppedRef.current.has(job.id) || isStale()) continue;
        update(job.id, { status: 'running', percent: 0, error: undefined });
        try {
          const result = await compressImage(job.file, settingsRef.current);
          // The file left the list, or a newer batch superseded this one
          // while it was encoding; never publish the stale result.
          if (droppedRef.current.has(job.id) || isStale()) continue;
          const url = URL.createObjectURL(result.blob);
          const previousUrl = resultUrlsRef.current.get(job.id);
          if (previousUrl && previousUrl !== url) URL.revokeObjectURL(previousUrl);
          resultUrlsRef.current.set(job.id, url);
          summary.done++;
          summary.before += job.file.size;
          summary.saved += Math.max(0, job.file.size - result.blob.size);
          update(job.id, {
            status: 'done',
            percent: 100,
            result: {
              blob: result.blob,
              url,
              width: result.width,
              height: result.height,
              mime: result.mime,
              keptOriginal: result.keptOriginal,
              keptReason: result.keptReason,
              gifFrames: result.gifFrames,
              apngFrames: result.apngFrames,
            },
          });
        } catch (error) {
          if (!droppedRef.current.has(job.id) && !isStale()) {
            update(job.id, { status: 'error', percent: 0, error: errorText(error) });
          }
        }
      }
      if (summary.done > 0 && generationRef.current === generation) {
        const percent = savedPercent(summary.before, summary.before - summary.saved);
        toast.ok(
          `${toFa(summary.done)} تصویر فشرده شد؛ ${formatBytes(summary.saved)} کمتر (${toFa(percent)}٪).`,
        );
      }
    });
  }

  function addFiles(files: File[]) {
    const accepted = files.filter(isImageFile);
    const rejected = files.length - accepted.length;
    if (rejected > 0) toast.err(`${rejected} فایل پشتیبانی نمی‌شود. فقط JPG، PNG، WebP، AVIF و GIF.`);
    if (accepted.length === 0) return;

    const created: Job[] = accepted.map((file) => ({
      id: uid(),
      file,
      url: URL.createObjectURL(file),
      status: 'ready',
      percent: 0,
    }));
    setJobs((prev) => [...prev, ...created]);
    queue(created);
  }

  function reapplyAll() {
    // Invalidate any batch still encoding with the old settings.
    generationRef.current++;
    for (const job of jobs) {
      if (job.result) URL.revokeObjectURL(job.result.url);
      resultUrlsRef.current.delete(job.id);
    }
    const all = jobs.map((job) => ({ ...job, result: undefined }));
    setJobs((prev) => prev.map((job) => ({ ...job, status: 'ready', result: undefined, error: undefined })));
    setAutoApplied(true);
    queue(all);
    toast.info('همهٔ تصاویر با تنظیمات جدید دوباره فشرده می‌شوند.');
  }

  function removeJob(id: string) {
    droppedRef.current.add(id);
    setJobs((prev) => {
      const job = prev.find((j) => j.id === id);
      if (job) {
        URL.revokeObjectURL(job.url);
        if (job.result) URL.revokeObjectURL(job.result.url);
        resultUrlsRef.current.delete(id);
      }
      return prev.filter((j) => j.id !== id);
    });
  }

  function clearAll() {
    const busy = jobs.some((job) => job.status === 'running');
    generationRef.current++;
    for (const job of jobs) {
      droppedRef.current.add(job.id);
      URL.revokeObjectURL(job.url);
      if (job.result) URL.revokeObjectURL(job.result.url);
      resultUrlsRef.current.delete(job.id);
    }
    setJobs([]);
    if (busy) toast.info('فشرده‌سازی در پس‌زمینه تمام می‌شود، ولی نتیجه‌اش دور ریخته می‌شود.');
  }

  function downloadJob(job: Job) {
    if (!job.result) return;
    const ext = outputExtension(job.result.mime);
    downloadBlob(job.result.blob, `${baseName(job.file.name)}-ember.${ext}`);
  }

  async function downloadAll() {
    const done = jobs.filter((j) => j.status === 'done' && j.result);
    if (done.length === 0) return;
    if (done.length === 1) return downloadJob(done[0]);
    const entries = done.map((job) => ({
      name: `${baseName(job.file.name)}-ember.${outputExtension(job.result!.mime)}`,
      data: job.result!.blob,
    }));
    try {
      const zip = await makeZip(entries, 'ember-images');
      downloadBlob(zip, 'ember-images.zip');
      toast.ok(`${toFa(done.length)} تصویر در یک فایل ZIP دانلود شد.`);
    } catch {
      toast.err('ساخت فایل ZIP ناموفق بود. تصاویر را تکی دانلود کن.');
    }
  }

  const doneJobs = jobs.filter((j) => j.status === 'done' && j.result);
  const running = jobs.some((j) => j.status === 'running');
  const totalSaved = doneJobs.reduce((sum, j) => sum + Math.max(0, j.file.size - j.result!.blob.size), 0);
  const totalBefore = doneJobs.reduce((sum, j) => sum + j.file.size, 0);
  const compareJob = jobs.find((j) => j.id === compareId && j.result);
  const hasFiles = jobs.length > 0;

  const settingsPanel = (
    <div className="panel settings">
      <div className="panel-head">
        <div className="panel-title">
          <Settings2 size={16} /> تنظیمات تصویر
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
              setSettings(DEFAULT_IMAGE_SETTINGS);
              toast.info('تنظیمات تصویر به حالت پیش‌فرض برگشت.');
            }}
          >
            <RotateCcw size={14} />
          </button>
        </div>
      </div>
      <div className="panel-body">
        <Field
          label="کیفیت"
          value={`${toFa(settings.quality)}٪`}
          hint="عدد کمتر = فایل کوچک‌تر. برای عکس معمولی ۸۰ خوب است؛ برای متن و اسکرین‌شات ۹۰ بهتر."
        >
          <Chips
            options={IMAGE_QUALITY_PRESETS.map((preset) => ({ value: preset.value, label: preset.label, hint: preset.hint }))}
            value={settings.quality}
            onChange={(quality) => setSettings((s) => ({ ...s, quality }))}
          />
          <div style={{ marginTop: 12 }}>
            <Slider
              ariaLabel="کیفیت تصویر"
              min={10}
              max={100}
              step={5}
              value={settings.quality}
              suffix="٪"
              onChange={(quality) => setSettings((s) => ({ ...s, quality }))}
            />
          </div>
        </Field>

        <Field
          label="فرمت خروجی"
          hint={
            settings.format === 'auto'
              ? 'خودکار: هر دو حالت WebP و JPEG ساخته می‌شوند و کوچک‌تر انتخاب می‌شود. PNG خودکار به WebP می‌رود تا حجم کم شود.'
              : settings.format === 'jpeg'
                ? 'JPEG — سازگارترین فرمت. شفافیت ندارد؛ بخش شفاف سفید می‌شود.'
                : settings.format === 'webp'
                  ? 'WebP — معمولاً ۲۵ تا ۳۵ درصد کوچک‌تر از JPEG با کیفیت مشابه.'
                  : 'PNG — بدون افت کیفیت و با شفافیت، ولی حجمش بزرگ‌تر است.'
          }
        >
          <Chips
            options={[
              { value: 'auto' as ImageFormat, label: 'خودکار' },
              { value: 'jpeg' as ImageFormat, label: 'JPEG' },
              { value: 'webp' as ImageFormat, label: 'WebP' },
              { value: 'png' as ImageFormat, label: 'PNG' },
            ]}
            value={settings.format}
            onChange={(format) => setSettings((s) => ({ ...s, format }))}
          />
        </Field>

        <Field
          label="حداکثر ابعاد"
          value={settings.maxWidth ? `${toFa(settings.maxWidth)}px` : 'بدون تغییر'}
          hint="بلندترین ضلع تصویر به این مقدار محدود می‌شود؛ تصویر کوچک‌تر بزرگ نمی‌شود."
        >
          <Chips
            options={PRESETS.map((p) => ({ value: p.value, label: p.label }))}
            value={settings.maxWidth}
            onChange={(v) => setSettings((s) => ({ ...s, maxWidth: v, maxHeight: v }))}
          />
          <div style={{ marginTop: 10 }}>
            <div className="field-label" style={{ marginBottom: 6 }}>
              <span style={{ fontSize: 12 }}>عرض دلخواه</span>
            </div>
            <NumberField
              ariaLabel="حداکثر عرض تصویر به پیکسل"
              value={settings.maxWidth || null}
              min={MAX_SIDE_MIN}
              max={MAX_SIDE_MAX}
              step={10}
              unit="px"
              placeholder="بدون محدودیت"
              onChange={(width) =>
                setSettings((s) => ({ ...s, maxWidth: width ?? 0, maxHeight: width ?? 0 }))
              }
            />
            <div className="field-hint">بین ۶۴ تا ۱۰۰۰۰ پیکسل. خالی گذاشتن یعنی ابعاد اصلی حفظ شود.</div>
          </div>
        </Field>

        <div className="note">
          <AlertTriangle size={16} />
          <span>
            فشرده‌سازی تصویر، متادیتا (EXIF، GPS و …) را هم پاک می‌کند. برای پاک‌سازی بدون افت کیفیت از تب «پاک‌سازی
            متادیتا» استفاده کن. GIF متحرک برای حفظ انیمیشن بدون تغییر می‌ماند.
          </span>
        </div>
      </div>
      <div className="settings-footer">
        <button
          type="button"
          className="btn btn-primary btn-lg"
          disabled={!hasFiles || running}
          onClick={reapplyAll}
        >
          {running ? <Loader2 size={17} className="spin" /> : <RefreshCw size={16} />}
          {running ? 'در حال فشرده‌سازی…' : autoApplied ? 'اعمال دوباره' : 'اعمال روی همه'}
        </button>
        {!hasFiles && <div className="field-hint footer-hint">اول یک تصویر اضافه کن تا این دکمه فعال شود.</div>}
      </div>
    </div>
  );

  return (
    <div>
      <div className="workspace">
        <div>
          {hasFiles ? (
            <div className="panel">
              <div className="panel-head">
                <div className="panel-title">
                  <ImageIcon size={16} /> تصاویر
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
                    accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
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
                    return (
                      <div key={job.id} className={`job${done ? ' done' : ''}${job.status === 'error' ? ' failed' : ''}`}>
                        <button
                          type="button"
                          className="job-thumb"
                          title={done ? 'مقایسه' : undefined}
                          aria-label={done ? `مقایسه قبل و بعد: ${job.file.name}` : `پیش‌نمایش: ${job.file.name}`}
                          onClick={() => done && setCompareId(job.id)}
                          style={{ cursor: done ? 'pointer' : 'default' }}
                        >
                          <img src={job.url} alt="" loading="lazy" />
                          {done && !job.result!.keptOriginal && (
                            // Show what the user will download, faded in over the source.
                            <img className="thumb-after" src={job.result!.url} alt="" />
                          )}
                        </button>

                        <div className="job-main">
                          <div className="job-name" title={job.file.name}>
                            {job.file.name}
                          </div>
                          <div className="meta-row">
                            <span className="size">{formatBytes(job.file.size)}</span>
                            {done && (
                              <>
                                <span>→</span>
                                <span className="size">{formatBytes(job.result!.blob.size)}</span>
                                {saved > 0 && <span className="save">-{toFa(saved)}٪</span>}
                                {job.result!.width > 0 && job.result!.height > 0 && (
                                  <span className="num">
                                    {toFa(job.result!.width)}×{toFa(job.result!.height)}
                                  </span>
                                )}
                                <span className="badge">{job.result!.mime.replace('image/', '').toUpperCase()}</span>
                                {job.result!.keptOriginal && (
                                  <span className="warn">{keptText(job.result!)}</span>
                                )}
                              </>
                            )}
                          </div>
                          {job.status === 'running' && (
                            <>
                              <div className="progress indeterminate">
                                <span />
                              </div>
                              <div className="stage">
                                <Loader2 size={12} className="spin" /> در حال فشرده‌سازی…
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
                              <span className="badge ok">
                                <CheckCircle2 size={12} /> آماده
                              </span>
                            </>
                          )}
                          <button
                            type="button"
                            className="btn btn-icon btn-danger"
                            title="حذف"
                            onClick={() => removeJob(job.id)}
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div style={{ marginTop: 12 }}>
                  <DropZone
                    accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
                    onFiles={addFiles}
                    title="افزودن تصویر بیشتر"
                    subtitle="فایل را اینجا رها کن"
                    formats=""
                    compact
                  />
                </div>
              </div>
            </div>
          ) : (
            <>
              <DropZone
                accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
                onFiles={addFiles}
                title="تصویر را اینجا رها کن"
                subtitle="JPG، PNG، WebP، AVIF یا GIF — فشرده‌سازی خودکار و بدون آپلود."
                formats="JPG · PNG · WEBP · AVIF · GIF"
              />
              <Highlights
                items={[
                  { icon: Zap, title: 'همان لحظه', text: 'تصاویر با تنظیمات فعلی فوراً فشرده می‌شوند.' },
                  { icon: ShieldCheck, title: 'پاک‌سازی خودکار', text: 'متادیتا هنگام فشرده‌سازی حذف می‌شود.' },
                  { icon: Lock, title: 'بدون آپلود', text: 'همه‌چیز داخل مرورگر تو انجام می‌شود.' },
                ]}
              />
            </>
          )}

          <Guide
            steps={[
              'تصویر را انتخاب کن یا اینجا رها کن؛ فشرده‌سازی همان لحظه شروع می‌شود.',
              'اگر نتیجه خوب نبود، کیفیت و ابعاد را عوض کن و «اعمال روی همه» را بزن.',
              'با دکمهٔ چشم قبل و بعد را ببین، بعد دانلود کن.',
            ]}
            tips={[
              'برای شبکه‌های اجتماعی، عرض ۱۹۲۰ و کیفیت ۸۰ انتخاب امنی است.',
              'برای اسکرین‌شات و متن، کیفیت ۹۰ بگذار تا حروف تار نشوند.',
              'حالت «خودکار» بین WebP و JPEG کوچک‌تر را نگه می‌دارد.',
              'اگر فایل اصلی از خروجی کوچک‌تر باشد، اصل حفظ می‌شود.',
              'پاک‌کردن متادیتا بدون افت کیفیت، کار تب سوم است.',
            ]}
          />
        </div>
        {settingsPanel}
      </div>

      {compareJob && compareJob.result && (
        <CompareModal
          kind="image"
          title={`مقایسه — ${compareJob.file.name}`}
          before={{ url: compareJob.url, label: 'اصلی', size: compareJob.file.size }}
          after={{ url: compareJob.result.url, label: 'فشرده‌شده', size: compareJob.result.blob.size }}
          onClose={() => setCompareId(null)}
        />
      )}
    </div>
  );
}
