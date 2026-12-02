import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose); close.current = onClose;
  const titleId = useId();
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const items = () => Array.from(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), textarea, select, [tabindex="0"]') ?? []).filter(element => element.getClientRects().length > 0);
    (items()[0] ?? panel.current)?.focus();
    const focus = (event: FocusEvent) => { if (!panel.current?.contains(event.target as Node)) (items()[0] ?? panel.current)?.focus(); };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); close.current(); }
      if (event.key !== "Tab") return;
      const elements = items(); const first = elements[0]; const last = elements[elements.length - 1];
      if (!first) { event.preventDefault(); panel.current?.focus(); }
      else if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", key); document.addEventListener("focusin", focus);
    return () => { document.body.style.overflow = overflow; document.removeEventListener("keydown", key); document.removeEventListener("focusin", focus); previous?.focus(); };
  }, []);
  return createPortal(<div className="modal-backdrop"><div className="modal-panel" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={panel} tabIndex={-1}><header className="panel-heading"><h2 id={titleId}>{title}</h2><button className="button button-subtle" aria-label="Đóng hộp thoại" onClick={onClose}>✕</button></header>{children}</div></div>, document.body);
}
