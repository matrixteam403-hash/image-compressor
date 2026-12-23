import type { LucideIcon } from 'lucide-react';

export interface Highlight {
  icon: LucideIcon;
  title: string;
  text: string;
}

export function Highlights({ items }: { items: Highlight[] }) {
  return (
    <div className="highlights">
      {items.map(({ icon: Icon, title, text }) => (
        <div className="highlight" key={title}>
          <Icon size={17} />
          <div>
            <strong>{title}</strong>
            <span>{text}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
