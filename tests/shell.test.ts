import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { uid } from '../src/lib/format';

const root = join(__dirname, '..');

describe('app shell', () => {
  const html = readFileSync(join(root, 'index.html'), 'utf8');

  it('declares Persian RTL language and a responsive viewport', () => {
    expect(html).toMatch(/<html[^>]*lang="fa"[^>]*dir="rtl"/);
    expect(html).toContain('name="viewport"');
  });

  it('ships the favicon and service worker referenced by the shell', () => {
    expect(existsSync(join(root, 'public', 'favicon.svg'))).toBe(true);
    expect(existsSync(join(root, 'public', 'sw.js'))).toBe(true);
  });

  it('offers a keyboard skip link that targets the main landmark', () => {
    expect(html).toContain('href="#main"');
    const app = readFileSync(join(root, 'src', 'App.tsx'), 'utf8');
    expect(app).toMatch(/<main[^>]*id="main"/);
  });

  it('generates unique ids', () => {
    const ids = new Set(Array.from({ length: 200 }, () => uid()));
    expect(ids.size).toBe(200);
  });
});

describe('accessibility of job thumbnails', () => {
  for (const file of ['ImageTool.tsx', 'VideoTool.tsx']) {
    it(`${file}: the thumbnail button has an accessible name`, () => {
      const src = readFileSync(join(root, 'src', 'tools', file), 'utf8');
      const block = src.slice(src.indexOf('className="job-thumb"'));
      expect(block.slice(0, 400)).toContain('aria-label=');
    });
  }
});
