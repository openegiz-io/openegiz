import { useEffect, useId, useRef, type ReactNode, type ButtonHTMLAttributes } from 'react';
import { ArrowDownRight, ArrowUpRight, X } from 'lucide-react';
import { useWords } from './language';

export function IconButton({
  label,
  children,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className={'icon-button ' + className} title={label} aria-label={label} {...props}>
      {children}
    </button>
  );
}

export function Dialog({
  title,
  children,
  close,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  wide?: boolean;
}) {
  const { t } = useWords();
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? 'wide' : ''}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.currentTarget === e.target) close();
      }}
    >
      <div className="dialog-body">
        <header className="row">
          <h2 id={id}>{title}</h2>
          <IconButton label={t('Close', 'Закрыть', 'Жабу')} onClick={close}>
            <X />
          </IconButton>
        </header>
        {children}
      </div>
    </dialog>
  );
}
export function Change({ from, to, lower = true }: { from: number; to: number; lower?: boolean }) {
  const { number } = useWords();
  if (from === to) return <span className="muted">0%</span>;
  if (from === 0) return <span className="muted">—</span>;
  const good = lower ? to < from : to > from;
  return (
    <span className={'delta ' + (good ? 'gain' : 'loss')}>
      {to < from ? <ArrowDownRight /> : <ArrowUpRight />}
      {number(Math.abs((to / from - 1) * 100))}%
    </span>
  );
}
export function Metric({ label, value, hint }: { label: ReactNode; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="metric">
      <div className="metric-label">{label}</div>
      <div className="metric-value">{value}</div>
      {hint && <div className="metric-hint">{hint}</div>}
    </div>
  );
}
export function Alert({ children }: { children: ReactNode }) {
  return (
    <div className="alert" role="alert">
      {children}
    </div>
  );
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Bar({ value, max, accent = false }: { value: number; max: number; accent?: boolean }) {
  return (
    <div className={'bar' + (accent ? ' accent' : '')}>
      <i style={{ width: Math.min(100, max ? (100 * value) / max : 0) + '%' }} />
    </div>
  );
}
