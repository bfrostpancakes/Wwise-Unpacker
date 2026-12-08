import React from 'react';
import { Play, RotateCcw, Replace } from 'lucide-react';
import { AudioEntry } from '../../shared/types';
import { codecLabel, formatBytes, formatDuration } from '../formatters';
import { canAcceptRowDragOver, isSingleRowReplacementDrop } from '../replacementFlow';

interface TrackRowProps {
  entry: AudioEntry;
  rowHeight: number;
  isSelected: boolean;
  isActive: boolean;
  isDropTarget: boolean;
  canRepack: boolean;
  onToggleSelect: (uid: string) => void;
  onPlay: (entry: AudioEntry) => void;
  onDragOver: (uid: string) => void;
  onDragLeave: (uid: string) => void;
  onDropFile: (entry: AudioEntry, filePath: string, fileName: string, fileSize: number) => void;
  onPickReplacement: (entry: AudioEntry) => void;
  onClearReplacement: (uid: string) => void;
}

export const TrackRow: React.FC<TrackRowProps> = React.memo(
  ({
    entry,
    rowHeight,
    isSelected,
    isActive,
    isDropTarget,
    canRepack,
    onToggleSelect,
    onPlay,
    onDragOver,
    onDragLeave,
    onDropFile,
    onPickReplacement,
    onClearReplacement,
  }) => {
    const isModified = Boolean(entry.replacementPath);
    return (
      <div
        className={[
          'track-row',
          isActive ? 'track-active' : '',
          isModified ? 'track-modified' : '',
          isDropTarget ? 'track-drop-target' : '',
        ].join(' ')}
        style={{ height: rowHeight }}
        onDragOver={(e) => {
          if (!canRepack || !canAcceptRowDragOver(e.dataTransfer)) return;
          e.preventDefault();
          e.stopPropagation();
          onDragOver(entry.uid);
        }}
        onDragLeave={(e) => {
          const related = e.relatedTarget as Node | null;
          if (related && e.currentTarget.contains(related)) return;
          onDragLeave(entry.uid);
        }}
        onDrop={(e) => {
          onDragLeave(entry.uid);
          if (!canRepack || !isSingleRowReplacementDrop(e.dataTransfer.files)) return;
          e.preventDefault();
          e.stopPropagation();
          const file = e.dataTransfer.files[0];
          const fp = window.wwiseApi.getPathForFile(file);
          if (fp) onDropFile(entry, fp, file.name, file.size);
        }}
      >
        <div className="col-check">
          <input
            type="checkbox"
            checked={isSelected}
            onChange={() => onToggleSelect(entry.uid)}
          />
        </div>
        <div className="col-play">
          <button
            className="btn-play-row"
            data-track-play-uid={entry.uid}
            title="Preview audio (Tab: next, Shift+Tab: previous)"
            onClick={() => onPlay(entry)}
          >
            <Play size={13} />
          </button>
        </div>
        <div className="col-id mono">
          <div>{entry.id}</div>
          <div className="id-hex">{entry.idHex}</div>
        </div>
        <div className="col-cue truncate">
          {isModified ? (
            <div className="mod-label truncate">
              <span className="badge badge-mod">REPLACED</span>
              <span className="truncate">{entry.replacementName}</span>
            </div>
          ) : (
            <div className="truncate">
              {entry.cueName || (
                <span className="muted-text">
                  {entry.parentBankId
                    ? `Embedded in BNK ${entry.parentBankId}`
                    : 'Drop .wav / .ogg / .mp3 / .wem here to replace'}
                </span>
              )}
            </div>
          )}
        </div>
        <div className="col-lang truncate muted-small">{entry.language}</div>
        <div className="col-codec">
          <span className={`badge badge-${entry.codec}`}>{codecLabel(entry.codec)}</span>
        </div>
        <div className="col-dur mono muted-small">{formatDuration(entry.durationSec)}</div>
        <div className="col-size mono muted-small">
          {formatBytes(entry.replacementSize ?? entry.size)}
        </div>
        <div className="col-actions">
          {canRepack && (
            <>
              <button
                className="btn-ghost btn-xs"
                title="Browse replacement audio file"
                onClick={() => onPickReplacement(entry)}
              >
                <Replace size={13} />
              </button>
              {isModified && (
                <button
                  className="btn-ghost btn-xs text-warn"
                  title="Revert to original audio"
                  onClick={() => onClearReplacement(entry.uid)}
                >
                  <RotateCcw size={13} />
                </button>
              )}
            </>
          )}
        </div>
      </div>
    );
  }
);
