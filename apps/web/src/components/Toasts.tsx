import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useApp } from '../state/AppContext';

export function Toasts() {
  const { toasts, dismissToast } = useApp();
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((toast) => {
        const Icon =
          toast.tone === 'success'
            ? CheckCircle2
            : toast.tone === 'warn'
              ? AlertTriangle
              : toast.tone === 'error'
                ? XCircle
                : Info;
        return (
          <div key={toast.id} className={`toast toast--${toast.tone}`}>
            <Icon size={16} />
            <span>{toast.message}</span>
            {toast.action && (
              <button
                className="toast-action"
                onClick={() => {
                  toast.action?.onClick();
                  dismissToast(toast.id);
                }}
              >
                {toast.action.label}
              </button>
            )}
            <button onClick={() => dismissToast(toast.id)} aria-label="Закрыть">
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
