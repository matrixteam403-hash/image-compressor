import { useEffect, useState } from 'react';
import { CheckCircle2, Info, XCircle } from 'lucide-react';

type ToastKind = 'ok' | 'err' | 'info';
interface ToastItem {
  id: number;
  kind: ToastKind;
  text: string;
}

let seq = 0;
const listeners = new Set<(items: ToastItem[]) => void>();
let items: ToastItem[] = [];

function emit() {
  for (const listener of listeners) listener(items);
}

function push(kind: ToastKind, text: string) {
  const id = ++seq;
  items = [...items, { id, kind, text }].slice(-4);
  emit();
  setTimeout(() => {
    items = items.filter((t) => t.id !== id);
    emit();
  }, 5000);
}

export const toast = {
  ok: (text: string) => push('ok', text),
  err: (text: string) => push('err', text),
  info: (text: string) => push('info', text),
};

export function Toaster() {
  const [list, setList] = useState<ToastItem[]>(items);

  useEffect(() => {
    listeners.add(setList);
    return () => {
      listeners.delete(setList);
    };
  }, []);

  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((item) => (
        <div className={`toast ${item.kind}`} key={item.id}>
          {item.kind === 'ok' ? <CheckCircle2 size={16} /> : item.kind === 'err' ? <XCircle size={16} /> : <Info size={16} />}
          <span>{item.text}</span>
        </div>
      ))}
    </div>
  );
}
