import React, { useEffect } from 'react';
import { AlertTriangle, ArrowRight, FileAudio, X } from 'lucide-react';
import { codecLabel, formatBytes } from '../formatters';
import { OverwriteDecision, PendingReplacement } from '../replacementFlow';

interface OverwriteConfirmModalProps {
  item: PendingReplacement;
  currentIndex: number;
  totalCount: number;
  onDecision: (decision: OverwriteDecision) => void;
}

export const OverwriteConfirmModal: React.FC<OverwriteConfirmModalProps> = ({
  item,
  currentIndex,
  totalCount,
  onDecision,
}) => {
  const remainingCount = totalCount - currentIndex;
  const isBatch = totalCount > 1;
  const hasExistingReplacement = Boolean(item.existingReplacementName);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onDecision(remainingCount > 1 ? 'no-all' : 'no');
      } else if (e.key === 'Enter') {
        e.preventDefault();
        onDecision('yes');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onDecision, remainingCount]);

  const currentLabel = hasExistingReplacement
    ? item.existingReplacementName!
    : item.cueName ||
      (item.parentBankId ? `Embedded in BNK ${item.parentBankId}` : `Original ${codecLabel(item.codec)} track`);

  const currentSize = hasExistingReplacement
    ? item.existingReplacementSize
    : item.originalSize;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="overwrite-modal-title"
      onClick={() => onDecision(remainingCount > 1 ? 'no-all' : 'no')}
    >
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-row">
            <AlertTriangle size={18} className="text-warn" />
            <h2 id="overwrite-modal-title">Overwrite Existing Audio?</h2>
            {isBatch && (
              <span className="badge badge-type">
                {currentIndex + 1} of {totalCount}
              </span>
            )}
          </div>
          <button
            className="btn-icon"
            title="Cancel"
            onClick={() => onDecision(remainingCount > 1 ? 'no-all' : 'no')}
          >
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <p className="muted-text" style={{ lineHeight: 1.5 }}>
            {hasExistingReplacement ? (
              <>
                Track <strong className="mono">{item.entryId}</strong> in{' '}
                <strong>{item.archiveName}</strong> already has a queued replacement. Overwrite it
                with <strong>{item.sourceName}</strong>?
              </>
            ) : (
              <>
                Track <strong className="mono">{item.entryId}</strong> already exists in{' '}
                <strong>{item.archiveName}</strong>. Do you want to overwrite it with{' '}
                <strong>{item.sourceName}</strong>?
              </>
            )}
          </p>

          <div className="overwrite-compare">
            <div className="overwrite-box">
              <div className="overwrite-box-label">
                {hasExistingReplacement ? 'Current Replacement' : 'Existing Track'}
              </div>
              <div className="overwrite-box-main">
                <span className="mono">{item.entryId}</span>
                <span className="id-hex mono">{item.entryIdHex}</span>
                <span className={`badge badge-${item.codec}`}>{codecLabel(item.codec)}</span>
              </div>
              <div className="overwrite-box-sub truncate" title={currentLabel}>
                {currentLabel}
              </div>
              {currentSize != null && currentSize > 0 && (
                <div className="muted-small mono">{formatBytes(currentSize)}</div>
              )}
            </div>

            <div className="overwrite-arrow">
              <ArrowRight size={18} className="text-mod" />
            </div>

            <div className="overwrite-box overwrite-box-new">
              <div className="overwrite-box-label">New Audio File</div>
              <div className="overwrite-box-main truncate" title={item.sourceName}>
                <FileAudio size={15} className="text-mod" style={{ flexShrink: 0 }} />
                <span className="truncate">{item.sourceName}</span>
              </div>
              <div className="overwrite-box-sub mono truncate" title={item.sourcePath}>
                {item.sourcePath}
              </div>
              {item.sourceSize > 0 && (
                <div className="muted-small mono">{formatBytes(item.sourceSize)}</div>
              )}
            </div>
          </div>
        </div>

        <div className="modal-footer overwrite-footer">
          {remainingCount > 1 ? (
            <div className="overwrite-footer-left">
              <button className="btn-ghost" onClick={() => onDecision('no-all')}>
                No to All ({remainingCount})
              </button>
              <button className="btn-secondary" onClick={() => onDecision('yes-all')}>
                Yes to All ({remainingCount})
              </button>
            </div>
          ) : (
            <div />
          )}
          <div className="overwrite-footer-right">
            <button className="btn-secondary" onClick={() => onDecision('no')}>
              No
            </button>
            <button className="btn-mod" autoFocus onClick={() => onDecision('yes')}>
              Yes, Overwrite
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
