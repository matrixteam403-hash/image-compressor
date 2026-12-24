import { useState } from 'react';
import { BookOpen, ChevronDown } from 'lucide-react';
import { toFa } from '../lib/format';

/**
 * Three short steps plus an optional list of tips that expands in place.
 * The panel animates with grid rows, so no height measuring is needed.
 */
export function Guide({
  steps,
  tips,
  label = 'نکته‌ها برای نتیجهٔ بهتر',
}: {
  steps: string[];
  tips: string[];
  label?: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <section className="guide" aria-label="راهنمای گام‌به‌گام">
      <ol className="guide-steps">
        {steps.map((step, index) => (
          <li className="guide-step" key={step} style={{ ['--i' as string]: index }}>
            <span className="guide-num">{toFa(index + 1)}</span>
            <span>{step}</span>
          </li>
        ))}
      </ol>

      <button
        type="button"
        className={`guide-toggle${open ? ' open' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <BookOpen size={14} />
        <span>{label}</span>
        <ChevronDown size={14} className="guide-chevron" />
      </button>

      <div className={`guide-tips${open ? ' open' : ''}`}>
        <div className="guide-tips-inner">
          <ul>
            {tips.map((tip) => (
              <li key={tip}>{tip}</li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
