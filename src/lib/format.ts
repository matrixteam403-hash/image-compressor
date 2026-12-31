/** Persian digits, so step numbers and counters match the rest of the UI. */
export function toFa(value: number | string): string {
  const digits = '۰۱۲۳۴۵۶۷۸۹';
  return String(value)
    .replace(/[0-9]/g, (d) => digits[Number(d)])
    // Persian writes the decimal separator as "٫", not a Latin dot.
    .replace(/([۰-۹])\.(?=[۰-۹])/g, '$1٫');
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function formatBytes(bytes: number, digits = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return toFa('0 B');
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, i);
  const fixed = i === 0 ? 0 : value >= 100 ? 0 : digits;
  return toFa(`${value.toFixed(fixed)} ${units[i]}`);
}

export function formatDuration(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds)) return '—';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return toFa(`${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`);
  return toFa(`${m}:${String(s).padStart(2, '0')}`);
}

/** Shrink percentage, rounded. Positive = smaller. */
export function savedPercent(before: number, after: number): number {
  if (!before) return 0;
  return Math.max(0, Math.round(((before - after) / before) * 100));
}

export function baseName(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

export function extension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function safeFileName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    // Windows strips trailing dots/spaces, which can collide or empty a name.
    .replace(/[. ]+$/, '');
  // '', '..' and friends must never reach a download or a ZIP entry.
  if (!cleaned || /^[-.]+$/.test(cleaned)) return 'file';
  return cleaned;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFileName(filename);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function uid(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
