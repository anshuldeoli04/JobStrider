import { useEffect, useRef } from 'react';
import { AlertCircle, CheckCircle2, Info, TriangleAlert, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';

const iconMap = {
  success: CheckCircle2,
  error: AlertCircle,
  warning: TriangleAlert,
  info: Info
};

function ToastItem({ toast, onDismiss }) {
  const Icon = iconMap[toast.type] || Info;

  useEffect(() => {
    const timer = window.setTimeout(() => onDismiss(toast.id), toast.duration || 4000);
    return () => window.clearTimeout(timer);
  }, [toast.id, toast.duration, onDismiss]);

  return (
    <article role="status" className={`toast ${toast.type}`}>
      <Icon size={18} style={{ flexShrink: 0, marginTop: 1 }} />
      <div style={{ minInlineSize: 0, flex: 1 }}>
        <strong>{toast.title}</strong>
        <p>{toast.message}</p>
      </div>
      <button
        type="button"
        className="toast-dismiss"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss notification"
      >
        <X size={14} />
      </button>
    </article>
  );
}

export default function ToastViewport() {
  const notifications = useAppStore((state) => state.notifications);
  const dismissToast = useAppStore((state) => state.dismissToast);
  const viewportRef = useRef(null);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el || typeof el.showPopover !== 'function' || typeof el.hidePopover !== 'function') return;

    try {
      if (notifications.length > 0) {
        if (el.matches?.(':popover-open')) {
          el.hidePopover();
        }
        el.showPopover();
      } else if (el.matches?.(':popover-open')) {
        el.hidePopover();
      }
    } catch {}
  }, [notifications.length]);

  return (
    <div ref={viewportRef} popover="manual" className="toast-viewport" aria-live="polite">
      {notifications.map((toast) => (
        <ToastItem key={toast.id} toast={toast} onDismiss={dismissToast} />
      ))}
    </div>
  );
}
