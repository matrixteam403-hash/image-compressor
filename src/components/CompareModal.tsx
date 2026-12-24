import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { formatBytes } from '../lib/format';

export interface CompareSide {
  url: string;
  label: string;
  size: number;
}

export function CompareModal({
  title,
  before,
  after,
  kind,
  onClose,
}: {
  title: string;
  before: CompareSide;
  after: CompareSide;
  kind: 'image' | 'video';
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  // The parent passes a fresh arrow function on each render. A ref keeps the
  // focus and key listener setup from running again on every progress tick.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    // Freeze the page behind the dialog, then restore the previous scroll lock state.
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      // Keep Tab inside the dialog.
      const dialog = dialogRef.current;
      if (!dialog) return;
      const items = Array.from(
        dialog.querySelectorAll<HTMLElement>('button, video[controls], a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
      );
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && (active === first || active === document.body)) {
        e.preventDefault();
        last.focus();
      }
    };

    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus?.();
    };
  }, []);

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <div className="modal" ref={dialogRef} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong style={{ fontSize: 14 }}>{title}</strong>
          <button ref={closeRef} className="btn btn-icon" onClick={onClose} aria-label="بستن">
            <X size={17} />
          </button>
        </div>
        <div className="modal-body">
          <div className="compare">
            <figure>
              {kind === 'image' ? <img src={before.url} alt={before.label} /> : <video src={before.url} controls />}
              <figcaption>
                {before.label} — <span className="num">{formatBytes(before.size)}</span>
              </figcaption>
            </figure>
            <figure>
              {kind === 'image' ? <img src={after.url} alt={after.label} /> : <video src={after.url} controls />}
              <figcaption>
                {after.label} — <span className="num">{formatBytes(after.size)}</span>
              </figcaption>
            </figure>
          </div>
        </div>
      </div>
    </div>
  );
}
