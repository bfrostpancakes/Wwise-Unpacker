import React from 'react';
import { AlertTriangle, CheckCircle2, X } from 'lucide-react';

export interface ToastMessage {
  id: number;
  kind: 'info' | 'ok' | 'warn' | 'err';
  text: string;
  openPath?: string;
}

interface ToastStackProps {
  toasts: ToastMessage[];
  onDismiss: (id: number) => void;
}

export const ToastStack: React.FC<ToastStackProps> = ({ toasts, onDismiss }) => (
  <div className="toast-stack">
    {toasts.map((t) => (
      <div key={t.id} className={`toast toast-${t.kind}`}>
        {t.kind === 'ok' ? (
          <CheckCircle2 size={15} className="text-ok" />
        ) : t.kind === 'err' || t.kind === 'warn' ? (
          <AlertTriangle size={15} className={t.kind === 'err' ? 'text-err' : 'text-warn'} />
        ) : null}
        <span style={{ flex: 1 }}>{t.text}</span>
        {t.openPath && (
          <button
            className="btn-ghost btn-xs text-accent"
            onClick={() => window.wwiseApi.openInExplorer(t.openPath!)}
          >
            Open
          </button>
        )}
        <button className="btn-icon-xs" onClick={() => onDismiss(t.id)}>
          <X size={13} />
        </button>
      </div>
    ))}
  </div>
);
