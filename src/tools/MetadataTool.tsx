import { useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eraser,
  FileCheck2,
  FileImage,
  Loader2,
  Lock,
  ShieldCheck,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import { DropZone } from '../components/DropZone';
import { Highlights } from '../components/Highlights';
import { Guide } from '../components/Guide';
import { toast } from '../lib/toast';
import { baseName, downloadBlob, formatBytes, toFa, uid } from '../lib/format';
import { makeZip } from '../lib/zip';
import {
  analyzeMetadata,
  cleanFile,
  kindLabel,
  supportedKind,
  type ImageKind,
  type MetaReport,
} from './metadata/engine';

type Status = 'scanning' | 'ready' | 'cleaning' | 'done' | 'error' | 'unsupported';

interface Job {
  id: string;
  file: File;
  url: string;
  kind: ImageKind;
  status: Status;
  percent: number;
  report?: MetaReport;
  error?: string;
  result?: {
    blob: Blob;
    url: string;
    verified: boolean | null;
    keptOriginal: boolean;
  };
}

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
};

function cleanName(job: Job, blob: Blob): string {
  const ext = EXT[blob.type] ?? job.file.name.split('.').pop() ?? 'bin';
  return `${baseName(job.file.name)}-clean.${ext}`;
}

export default function MetadataTool() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [running, setRunning] = useState(false);
  const filesRef = useRef<HTMLInputElement>(null);
  /** Files the user removed or cleared, so a running clean can skip them. */
  const droppedRef = useRef<Set<string>>(new Set());
  /** Bumped by a clear, so an old run stays quiet at the end. */
  const generationRef = useRef(0);

  function update(id: string, patch: Partial<Job>) {
    setJobs((prev) => prev.map((job) => (job.id === id ? { ...job, ...patch } : job)));
  }

  async function addFiles(files: File[]) {
    const created: Job[] = files.map((file) => ({
      id: uid(),
      file,
      url: URL.createObjectURL(file),
      kind: 'other',
      status: 'scanning',
      percent: 0,
    }));
    setJobs((prev) => [...prev, ...created]);

    for (const job of created) {
      try {
        const report = await analyzeMetadata(job.file);
        update(job.id, {
          kind: report.kind,
          report,
          status: supportedKind(report.kind) ? 'ready' : 'unsupported',
        });
      } catch {
        update(job.id, { status: 'error', error: 'این فایل خوانده نشد.' });
      }
    }
  }

  async function cleanAll() {
    const queue = jobs.filter((j) => j.status === 'ready');
    if (queue.length === 0) {
      toast.info('فایلی برای پاک‌سازی نیست.');
      return;
    }
    setRunning(true);
    const generation = generationRef.current;
    let cleaned = 0;
    let verifiedCount = 0;
    let keptCount = 0;

    for (const job of queue) {
      if (droppedRef.current.has(job.id)) continue;
      update(job.id, { status: 'cleaning', percent: 0, error: undefined });
      try {
        const result = await cleanFile(job.file, (percent) => update(job.id, { percent }));
        // The file left the list while it was being cleaned; drop the result.
        if (droppedRef.current.has(job.id)) continue;
        const url = URL.createObjectURL(result.blob);

        // Scan the result again, images and videos alike, so "verified" is real.
        const check = await analyzeMetadata(new File([result.blob], job.file.name, { type: result.mime }));
        const verified: boolean | null = check.findings.length === 0;

        cleaned++;
        if (verified === true) verifiedCount++;
        if (result.keptOriginal) keptCount++;
        update(job.id, { status: 'done', percent: 100, result: { blob: result.blob, url, verified, keptOriginal: result.keptOriginal } });
      } catch (error) {
        update(job.id, {
          status: 'error',
          percent: 0,
          error: error instanceof Error ? error.message : 'پاک‌سازی ناموفق بود.',
        });
      }
    }
    setRunning(false);
    if (cleaned > 0 && generationRef.current === generation) {
      const keptNote = keptCount > 0 ? ` ${toFa(keptCount)} فایل بدون تغییر ماند.` : '';
      toast.ok(
        verifiedCount === cleaned
          ? `${toFa(cleaned)} فایل تمیز و دوباره بررسی شد؛ متادیتایی پیدا نشد.${keptNote}`
          : `${toFa(cleaned)} فایل پردازش شد؛ ${toFa(verifiedCount)} فایل تأیید شد و ${toFa(cleaned - verifiedCount)} فایل نیاز به بازبینی دارد.${keptNote}`,
      );
    }
  }

  function removeJob(id: string) {
    droppedRef.current.add(id);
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
    generationRef.current++;
    for (const job of jobs) {
      droppedRef.current.add(job.id);
      URL.revokeObjectURL(job.url);
      if (job.result) URL.revokeObjectURL(job.result.url);
    }
    setJobs([]);
  }

  function downloadJob(job: Job) {
    if (!job.result) return;
    downloadBlob(job.result.blob, cleanName(job, job.result.blob));
  }

  async function downloadAll() {
    const done = jobs.filter((j) => j.status === 'done' && j.result);
    if (done.length === 0) return;
    if (done.length === 1) return downloadJob(done[0]);
    const entries = done.map((job) => ({
      name: cleanName(job, job.result!.blob),
      data: job.result!.blob,
    }));
    try {
      const zip = await makeZip(entries, 'ember-clean');
      downloadBlob(zip, 'ember-clean.zip');
      toast.ok(`${toFa(done.length)} فایل تمیز در یک ZIP دانلود شد.`);
    } catch {
      toast.err('ساخت فایل ZIP ناموفق بود. فایل‌ها را تکی دانلود کن.');
    }
  }

  const ready = jobs.filter((j) => j.status === 'ready').length;
  const doneJobs = jobs.filter((j) => j.status === 'done' && j.result);
  const foundCount = jobs.reduce((sum, j) => sum + (j.report?.findings.length ?? 0), 0);
  const savedBytes = doneJobs.reduce((sum, j) => sum + Math.max(0, j.file.size - j.result!.blob.size), 0);
  const hasFiles = jobs.length > 0;

  const actionPanel = (
    <div className="panel settings">
      <div className="panel-head">
        <div className="panel-title">
          <ShieldCheck size={16} /> پاک‌سازی متادیتا
        </div>
      </div>
      <div className="panel-body">
        <div className="stat" style={{ justifyContent: 'space-between', display: 'flex', marginBottom: 10 }}>
          <span>فایل‌ها</span>
          <strong style={{ fontSize: 14 }}>{toFa(jobs.length)}</strong>
        </div>
        <div className="stat" style={{ justifyContent: 'space-between', display: 'flex', marginBottom: 10 }}>
          <span>آمادهٔ پاک‌سازی</span>
          <strong style={{ fontSize: 14 }} className="orange">
            {toFa(ready)}
          </strong>
        </div>
        <div className="stat" style={{ justifyContent: 'space-between', display: 'flex', marginBottom: 10 }}>
          <span>متادیتای پیداشده</span>
          <strong style={{ fontSize: 14 }}>{toFa(foundCount)} مورد</strong>
        </div>
        <div
          className="stat"
          style={{ justifyContent: 'space-between', display: 'flex', marginBottom: savedBytes > 0 ? 10 : 16 }}
        >
          <span>تمیزشده</span>
          <strong style={{ fontSize: 14 }} className="green">
            {toFa(doneJobs.length)}
          </strong>
        </div>
        {savedBytes > 0 && (
          <div className="stat" style={{ justifyContent: 'space-between', display: 'flex', marginBottom: 16 }}>
            <span>حجم کمتر</span>
            <strong style={{ fontSize: 14 }}>{formatBytes(savedBytes)}</strong>
          </div>
        )}

        <div className="note">
          <AlertTriangle size={16} />
          <span>
            عکس‌ها بدون کدگذاری دوباره تمیز می‌شوند، پس کیفیت تصویر تغییر نمی‌کند. ویدیو هم فقط بازبسته‌بندی می‌شود و
            کیفیتش پایین نمی‌آید.
          </span>
        </div>
      </div>
      <div className="settings-footer">
        <button type="button" className="btn btn-primary btn-lg" disabled={running || ready === 0} onClick={cleanAll}>
          {running ? <Loader2 size={17} className="spin" /> : <Eraser size={17} />}
          {running ? 'در حال پاک‌سازی…' : `پاک‌سازی همه (${toFa(ready)})`}
        </button>
        {!hasFiles && <div className="field-hint footer-hint">اول یک فایل اضافه کن تا این دکمه فعال شود.</div>}
        {doneJobs.length > 1 && (
          <button type="button" className="btn btn-lg" style={{ marginTop: 8 }} onClick={downloadAll}>
            <Download size={16} /> دانلود همه در ZIP ({toFa(doneJobs.length)})
          </button>
        )}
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
                  <FileCheck2 size={16} /> فایل‌ها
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
                    onChange={(e) => {
                      if (e.target.files) addFiles(Array.from(e.target.files));
                      e.target.value = '';
                    }}
                  />
                </div>
              </div>

              <div className="panel-body tight">
                <div className="job-list">
                  {jobs.map((job) => {
                    const isImage = job.kind === 'jpeg' || job.kind === 'png' || job.kind === 'webp' || job.kind === 'gif';
                    const report = job.report;
                    return (
                      <div
                        key={job.id}
                        className={`job${job.status === 'done' ? ' done' : ''}${
                          job.status === 'error' || job.status === 'unsupported' ? ' failed' : ''
                        }`}
                      >
                        <div className="job-thumb">
                          {isImage ? (
                            <img src={job.url} alt="" loading="lazy" />
                          ) : (
                            <FileImage size={22} />
                          )}
                          <span className="kind">{kindLabel(job.kind)}</span>
                        </div>

                        <div className="job-main">
                          <div className="job-name" title={job.file.name}>
                            {job.file.name}
                          </div>
                          <div className="meta-row">
                            <span className="size">{formatBytes(job.file.size)}</span>
                            {job.status === 'done' && job.result && (
                              <>
                                <span>→</span>
                                <span className="size">{formatBytes(job.result.blob.size)}</span>
                                {/* Both sizes can round to the same label; the exact saving stays visible. */}
                                {job.result.blob.size < job.file.size && (
                                  <span className="save">-{formatBytes(job.file.size - job.result.blob.size)}</span>
                                )}
                                {job.result.verified === true && (
                                  <span className="save">
                                    <CheckCircle2 size={11} style={{ display: 'inline', verticalAlign: '-2px' }} /> تأیید شد
                                  </span>
                                )}
                                {job.result.verified === false && <span className="warn">بازبینی لازم است</span>}
                              </>
                            )}
                          </div>

                          <div className="meta-chips">
                            {job.status === 'scanning' && (
                              <span className="stage">
                                <Loader2 size={11} className="spin" /> بررسی…
                              </span>
                            )}
                            {job.status === 'cleaning' && (
                              <>
                                {/* Most image cleaners have no real percentage, so the bar sweeps. */}
                                <div
                                  className={`progress${job.percent > 0 ? '' : ' indeterminate'}`}
                                  style={{ width: '100%', marginInlineEnd: 0 }}
                                >
                                  <span style={{ width: `${Math.max(3, job.percent)}%` }} />
                                </div>
                                <span className="stage">
                                  <Loader2 size={11} className="spin" /> پاک‌سازی…
                                  {job.percent > 0 ? ` ${toFa(job.percent)}٪` : ''}
                                </span>
                              </>
                            )}
                            {job.status === 'unsupported' && (
                              <span className="fail">این نوع فایل پشتیبانی نمی‌شود.</span>
                            )}
                            {job.status === 'error' && <span className="fail">{job.error}</span>}

                            {report && report.findings.length > 0 && job.status !== 'done' && (
                              <>
                                {report.findings.map((finding) => (
                                  <span className="meta-tag" key={finding.label} title={`${formatBytes(finding.bytes)}`}>
                                    {finding.label}
                                    {finding.bytes > 0 ? ` · ${formatBytes(finding.bytes)}` : ''}
                                  </span>
                                ))}
                              </>
                            )}
                            {report && report.findings.length === 0 && job.status === 'ready' && (
                              <span className="meta-tag clean">متادیتای اضافه پیدا نشد</span>
                            )}
                            {job.status === 'done' && (
                              <span className="meta-tag clean">
                                {job.result?.keptOriginal && report && report.findings.length > 0
                                  ? 'فایل اصلی حفظ شد؛ متادیتا پاک نشد'
                                  : job.result?.verified === false
                                  ? 'پس از پاک‌سازی هنوز متادیتا پیدا شد'
                                  : job.result?.keptOriginal
                                  ? 'متادیتایی برای حذف نبود؛ فایل اصلی حفظ شد'
                                  : report && report.findings.length > 0
                                  ? `${toFa(report.findings.length)} مورد پاک شد`
                                  : 'بازبینی و تمیز شد'}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="job-actions">
                          {job.status === 'done' && job.result && (
                            <>
                              {job.result.verified === true ? (
                                <span className="badge ok">
                                  <CheckCircle2 size={12} /> تأیید شد
                                </span>
                              ) : (
                                <span className="badge err">
                                  <AlertTriangle size={12} /> بازبینی لازم است
                                </span>
                              )}
                              <button type="button" className="btn btn-sm btn-primary" onClick={() => downloadJob(job)}>
                                <Download size={14} /> دانلود
                              </button>
                            </>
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
                    accept=""
                    onFiles={addFiles}
                    title="افزودن فایل بیشتر"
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
                accept=""
                onFiles={addFiles}
                title="فایل را اینجا رها کن"
                subtitle="متادیتای پنهان را پیدا و پاک می‌کنیم: EXIF، GPS، XMP، زمان و نام دستگاه."
                formats="JPG · PNG · WEBP · GIF · MP4 · MOV · WEBM"
              />
              <Guide
                steps={[
                  'فایل را رها کن؛ Ember اول متادیتا را پیدا می‌کند و گزارش می‌دهد.',
                  '«پاک‌سازی همه» را بزن؛ کیفیت تصویر تغییر نمی‌کند.',
                  'نتیجه دوباره بررسی می‌شود؛ بعد دانلود کن.',
                ]}
                tips={[
                  'برای عکس، کیفیت پیکسل‌ها دست‌نخورده می‌ماند؛ فقط بلوک‌های اضافه حذف می‌شوند.',
                  'برای ویدیو، فقط متادیتای کانتینر (زمان، سازنده، برچسب) حذف می‌شود.',
                  'اگر «متادیتای اضافه پیدا نشد» دیدی، فایل از قبل تمیز است.',
                  'در JPEG پروفایل رنگ ICC و تنظیم رنگ Adobe حفظ می‌شود تا رنگ عکس عوض نشود؛ فقط متادیتای شخصی حذف می‌شود.',
                  'برای ارسال به دیگران، اول این تب و بعد فشرده‌سازی را استفاده کن.',
                ]}
              />
              <Highlights
                items={[
                  { icon: Sparkles, title: 'بدون افت کیفیت', text: 'عکس‌ها بدون کدگذاری دوباره پاک می‌شوند.' },
                  { icon: Zap, title: 'سریع و گروهی', text: 'چند فایل را با هم تمیز کن و یک‌جا دانلود کن.' },
                  { icon: Lock, title: 'چیزی ارسال نمی‌شود', text: 'فایل روی دستگاه تو می‌ماند؛ نه سرور، نه حساب.' },
                ]}
              />
            </>
          )}
        </div>
        {actionPanel}
      </div>

      {!hasFiles && (
        <div className="note" style={{ marginTop: 16 }}>
          <AlertTriangle size={16} />
          <span>
            فرمت‌های پشتیبانی‌شده: JPEG، PNG، WebP و GIF به‌صورت بدون افت کیفیت؛ MP4، MOV و WebM بدون کدگذاری دوباره.
            PDF، HEIC، MP3 و فایل‌های آفیس فعلاً پشتیبانی نمی‌شوند.
          </span>
        </div>
      )}
    </div>
  );
}
