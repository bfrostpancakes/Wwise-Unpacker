import React from 'react';
import { Archive, FolderPlus, X, Layers } from 'lucide-react';
import { LoadedArchive } from '../../shared/types';
import { formatBytes } from '../formatters';

interface ArchiveSidebarProps {
  archives: LoadedArchive[];
  activeArchiveId: string | null;
  onSelectArchive: (id: string) => void;
  onRemoveArchive: (id: string) => void;
  onOpenFiles: () => void;
}

export const ArchiveSidebar: React.FC<ArchiveSidebarProps> = ({
  archives,
  activeArchiveId,
  onSelectArchive,
  onRemoveArchive,
  onOpenFiles,
}) => {
  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <span className="sidebar-title">CONTAINERS ({archives.length})</span>
        <button className="btn-ghost btn-xs" onClick={onOpenFiles} title="Open .pck / .bnk / .wem">
          <FolderPlus size={14} /> Add
        </button>
      </div>

      <div className="sidebar-list">
        {archives.length === 0 ? (
          <div className="sidebar-empty">
            Drop <code>.pck</code>, <code>.bnk</code>, or <code>.wem</code> files anywhere in the
            window to begin.
          </div>
        ) : (
          archives.map((arch) => {
            const modCount = arch.entries.filter((e) => e.replacementPath).length;
            const active = arch.id === activeArchiveId;
            return (
              <div
                key={arch.id}
                className={`archive-item ${active ? 'archive-item-active' : ''}`}
                onClick={() => onSelectArchive(arch.id)}
              >
                <div className="archive-item-top">
                  <Archive size={15} className="text-accent" />
                  <span className="archive-item-name truncate" title={arch.path}>
                    {arch.name}
                  </span>
                  <button
                    className="btn-icon-xs"
                    title="Close container"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveArchive(arch.id);
                    }}
                  >
                    <X size={13} />
                  </button>
                </div>
                <div className="archive-item-meta">
                  <span className="badge badge-type">{arch.type.toUpperCase()}</span>
                  <span>{arch.entries.length.toLocaleString()} tracks</span>
                  <span>{formatBytes(arch.size)}</span>
                </div>
                {(modCount > 0 || arch.embeddedBanksCount > 0 || (arch.hircStats?.eventsCount ?? 0) > 0) && (
                  <div className="archive-item-tags">
                    {arch.embeddedBanksCount > 0 && (
                      <span className="mini-tag">
                        <Layers size={11} /> {arch.embeddedBanksCount} BNKs
                      </span>
                    )}
                    {arch.hircStats && arch.hircStats.eventsCount > 0 && (
                      <span className="mini-tag mini-tag-ctx">
                        {arch.hircStats.eventsCount} Events
                      </span>
                    )}
                    {modCount > 0 && (
                      <span className="mini-tag mini-tag-mod">{modCount} modified</span>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
