import { describe, expect, it } from 'vitest';
import { baseName, clamp, extension, formatBytes, formatDuration, safeFileName, savedPercent, toFa } from '../src/lib/format';

describe('format helpers', () => {
  it('converts digits to Persian and uses the Persian decimal separator', () => {
    expect(toFa(1234)).toBe('۱۲۳۴');
    expect(toFa('1.5 MB')).toBe('۱٫۵ MB');
  });

  it('formats byte sizes', () => {
    expect(formatBytes(0)).toBe('۰ B');
    expect(formatBytes(NaN)).toBe('۰ B');
    expect(formatBytes(512)).toBe('۵۱۲ B');
    expect(formatBytes(1536)).toBe('۱٫۵ KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('۵٫۰ MB');
  });

  it('formats durations', () => {
    expect(formatDuration()).toBe('—');
    expect(formatDuration(65)).toBe('۱:۰۵');
    expect(formatDuration(3725)).toBe('۱:۰۲:۰۵');
  });

  it('computes saved percentage without going negative', () => {
    expect(savedPercent(100, 25)).toBe(75);
    expect(savedPercent(100, 150)).toBe(0);
    expect(savedPercent(0, 10)).toBe(0);
  });

  it('handles file names', () => {
    expect(baseName('photo.final.jpg')).toBe('photo.final');
    expect(baseName('.hidden')).toBe('.hidden');
    expect(extension('A.PNG')).toBe('png');
    expect(extension('noext')).toBe('');
    expect(safeFileName('a/b:c  d?.png')).toBe('a-b-c d-.png');
  });

  it('clamps values', () => {
    expect(clamp(5, 0, 3)).toBe(3);
    expect(clamp(-1, 0, 3)).toBe(0);
  });
});
