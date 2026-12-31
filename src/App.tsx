import { useEffect, useState } from 'react';
import { Flame, Image as ImageIcon, ShieldCheck, Video, Zap, Lock, BadgeCheck } from 'lucide-react';
import { Toaster } from './lib/toast';
import VideoTool from './tools/VideoTool';
import ImageTool from './tools/ImageTool';
import MetadataTool from './tools/MetadataTool';

type Tool = 'video' | 'image' | 'meta';
const TAB_KEY = 'ember-tab-v1';

/** The last open tool, so a reload lands where the user was. */
function readTab(): Tool {
  try {
    const saved = localStorage.getItem(TAB_KEY);
    if (saved === 'video' || saved === 'image' || saved === 'meta') return saved;
  } catch {
    // storage can be blocked; the default tab is fine
  }
  return 'video';
}

const TABS: { id: Tool; label: string; short: string; icon: typeof Video }[] = [
  { id: 'video', label: 'فشرده‌سازی ویدیو', short: 'ویدیو', icon: Video },
  { id: 'image', label: 'فشرده‌سازی تصویر', short: 'تصویر', icon: ImageIcon },
  { id: 'meta', label: 'پاک‌سازی متادیتا', short: 'متادیتا', icon: ShieldCheck },
];

export default function App() {
  const [tool, setTool] = useState<Tool>(readTab);

  useEffect(() => {
    try {
      localStorage.setItem(TAB_KEY, tool);
    } catch {
      // ignore
    }
  }, [tool]);

  return (
    <div className="app">
      <div className="backdrop" />

      <header className="site-header">
        <div className="shell header-inner">
          <div className="brand">
            <span className="brand-mark">
              <Flame size={21} strokeWidth={2.2} />
            </span>
            <span className="brand-text">
              <span className="brand-name">
                Emb<span>er</span>
              </span>
              <span className="brand-tag">فشرده‌ساز و پاک‌کنندهٔ متادیتا</span>
            </span>
          </div>
          <div className="header-tags">
            <span className="pill">
              <Lock size={13} /> بدون آپلود
            </span>
            <span className="pill live">
              <span className="dot" /> اجرا در مرورگر
            </span>
          </div>
        </div>
      </header>

      <main className="main" id="main" tabIndex={-1}>
        <div className="shell">
          <section className="hero">
            <span className="eyebrow">
              <Zap size={13} /> سریع، رایگان، بدون تبلیغ
            </span>
            <h1>
              کوچک کن، تمیز کن،
              <br />
              <span className="grad">خصوصی بمان.</span>
            </h1>
            <p className="lede">
              ویدیو و تصویر را فشرده کن و متادیتای شخصی را از فایل‌ها پاک کن. همهٔ پردازش‌ها داخل مرورگر
              خودت انجام می‌شود؛ هیچ فایلی به سرور فرستاده نمی‌شود.
            </p>
            <div className="hero-points">
              <span>
                <BadgeCheck size={14} /> بدون حساب کاربری
              </span>
              <span>
                <Lock size={14} /> فایل‌ها روی دستگاه تو می‌مانند
              </span>
              <span>
                <Zap size={14} /> شتاب سخت‌افزاری با WebCodecs
              </span>
            </div>
          </section>

          <div className="switcher-wrap">
            <div className="switcher" role="tablist" aria-label="ابزارها">
              {TABS.map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    id={`tab-${tab.id}`}
                    role="tab"
                    aria-selected={tool === tab.id}
                    aria-controls={`tool-${tab.id}`}
                    className={`switch-tab${tool === tab.id ? ' active' : ''}`}
                    onClick={() => setTool(tab.id)}
                    onKeyDown={(e) => {
                      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                      e.preventDefault();
                      const index = TABS.findIndex((t) => t.id === tab.id);
                      const step = e.key === 'ArrowRight' ? -1 : 1;
                      const next = TABS[(index + step + TABS.length) % TABS.length];
                      setTool(next.id);
                      document.getElementById(`tab-${next.id}`)?.focus();
                    }}
                  >
                    <Icon size={17} />
                    <span className="tab-long">{tab.label}</span>
                    <span className="tab-short">{tab.short}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Every tool stays mounted so switching tabs never loses a queue. */}
          <div id="tool-video" role="tabpanel" aria-labelledby="tab-video" className="tool-view" style={{ display: tool === 'video' ? 'block' : 'none' }}>
            <VideoTool />
          </div>
          <div id="tool-image" role="tabpanel" aria-labelledby="tab-image" className="tool-view" style={{ display: tool === 'image' ? 'block' : 'none' }}>
            <ImageTool />
          </div>
          <div id="tool-meta" role="tabpanel" aria-labelledby="tab-meta" className="tool-view" style={{ display: tool === 'meta' ? 'block' : 'none' }}>
            <MetadataTool />
          </div>
        </div>
      </main>

      <footer className="footer">
        <div className="shell footer-inner">
          <div className="footer-tags">
            <span>
              <Flame size={14} /> Ember
            </span>
            <span>
              <Lock size={14} /> بدون آپلود، بدون ردیابی
            </span>
          </div>
          <div>
            ساخته‌شده با <strong>WebCodecs</strong> و <strong>Canvas</strong> — هیچ سروری در کار نیست.
          </div>
        </div>
      </footer>

      <Toaster />
    </div>
  );
}
