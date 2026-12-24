import { useRef, useState } from 'react';
import { Flame, FolderOpen } from 'lucide-react';

export function DropZone({
  accept,
  multiple = true,
  onFiles,
  title,
  subtitle,
  formats,
  compact = false,
}: {
  accept: string;
  multiple?: boolean;
  onFiles: (files: File[]) => void;
  title: string;
  subtitle: string;
  formats: string;
  compact?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const depth = useRef(0);

  function take(list: FileList | null) {
    if (!list || list.length === 0) return;
    onFiles(Array.from(list));
  }

  return (
    <div
      className={`drop${over ? ' over' : ''}`}
      onDragEnter={(e) => {
        e.preventDefault();
        depth.current++;
        setOver(true);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={(e) => {
        e.preventDefault();
        depth.current--;
        if (depth.current <= 0) {
          depth.current = 0;
          setOver(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        depth.current = 0;
        setOver(false);
        take(e.dataTransfer.files);
      }}
      onClick={() => inputRef.current?.click()}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={title}
      style={{ cursor: 'pointer' }}
    >
      {!compact && (
        <div className="drop-flame">
          <Flame size={30} strokeWidth={1.8} />
        </div>
      )}
      <h2>{title}</h2>
      <p>{subtitle}</p>
      <div className="drop-actions">
        <button
          type="button"
          className="btn btn-primary"
          onClick={(e) => {
            e.stopPropagation();
            inputRef.current?.click();
          }}
        >
          <FolderOpen size={16} />
          انتخاب فایل
        </button>
        <span className="drop-alt">{over ? 'رها کن تا اضافه شود' : 'یا فایل را اینجا رها کنید'}</span>
      </div>
      <div className="drop-formats">{formats}</div>
      <input
        ref={inputRef}
        type="file"
        hidden
        accept={accept}
        multiple={multiple}
        onChange={(e) => {
          take(e.target.files);
          e.target.value = '';
        }}
      />
    </div>
  );
}
