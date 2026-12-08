import React from 'react';
import { Activity, Download, PackageCheck } from 'lucide-react';
import { ExportFormat, LoadedArchive } from '../../shared/types';

interface ArchiveActionBarProps {
  archive: LoadedArchive;
  exportFormat: ExportFormat;
  selectedCount: number;
  modifiedCount: number;
  visibleCount: number;
  busy: boolean;
  onChangeFormat: (fmt: ExportFormat) => void;
  onUnpackAll: () => void;
  onUnpackSelected: () => void;
  onAnalyzeVisible: () => void;
  onOpenPack: () => void;
}

export const ArchiveActionBar: React.FC<ArchiveActionBarProps> = ({
  archive,
  exportFormat,
  selectedCount,
  modifiedCount,
  visibleCount,
  busy,
  onChangeFormat,
  onUnpackAll,
  onUnpackSelected,
  onAnalyzeVisible,
  onOpenPack,
}) => (
  <div className="action-bar">
    <div className="action-group">
      <span className="muted-small">Unpack Format:</span>
      <div className="format-pills">
        {(['ogg', 'wav', 'mp3', 'wem'] as ExportFormat[]).map((fmt) => (
          <button
            key={fmt}
            className={`format-pill ${exportFormat === fmt ? 'active' : ''}`}
            onClick={() => onChangeFormat(fmt)}
          >
            .{fmt.toUpperCase()}
          </button>
        ))}
      </div>
      <button
        className="btn-primary"
        disabled={busy || archive.entries.length === 0}
        onClick={onUnpackAll}
      >
        <Download size={15} /> Unpack All ({archive.entries.length})
      </button>
      {selectedCount > 0 && (
        <button className="btn-secondary" disabled={busy} onClick={onUnpackSelected}>
          Unpack Selected ({selectedCount})
        </button>
      )}
    </div>
    <div className="action-group">
      <button
        className="btn-secondary"
        disabled={busy || visibleCount === 0}
        title="Decode visible tracks lazily to compute Peak dBFS, Crest Factor, and Shot/Foley/Loop auto-tags (cached on disk)"
        onClick={onAnalyzeVisible}
      >
        <Activity size={14} /> Analyze Visible ({visibleCount.toLocaleString()})
      </button>
      {archive.canRepack && (
        <button
          className="btn-mod"
          disabled={busy || modifiedCount === 0}
          onClick={onOpenPack}
        >
          <PackageCheck size={15} /> Pack {archive.type.toUpperCase()} ({modifiedCount} replaced)
        </button>
      )}
    </div>
  </div>
);
