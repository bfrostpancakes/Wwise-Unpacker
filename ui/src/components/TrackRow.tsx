import React from 'react';
import { Play, RotateCcw, Replace, GitBranch } from 'lucide-react';
import { AudioEntry } from '../../shared/types';
import {
  codecLabel,
  formatAcousticTag,
  formatBankLabel,
  formatBytes,
  formatChannels,
  formatContainerKind,
  formatDuration,
  formatHexId,
} from '../formatters';
import { canAcceptRowDragOver, isSingleRowReplacementDrop } from '../replacementFlow';
import { ContextPivotFilter } from '../trackGrouping';

interface TrackRowProps {
  entry: AudioEntry;
  rowHeight: number;
  isSelected: boolean;
  isActive: boolean;
  isDropTarget: boolean;
  canRepack: boolean;
  showSignalColumn: boolean;
  onToggleSelect: (uid: string) => void;
  onPlay: (entry: AudioEntry) => void;
  onPivotContext?: (pivot: ContextPivotFilter) => void;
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
    showSignalColumn,
    onToggleSelect,
    onPlay,
    onPivotContext,
    onDragOver,
    onDragLeave,
    onDropFile,
    onPickReplacement,
    onClearReplacement,
  }) => {
    const isModified = Boolean(entry.replacementPath);
    const ctx = entry.wwiseContext;
    const primaryEventName = ctx?.eventNames?.[0];
    const primaryEventId = ctx?.eventIds?.[0];
    const bankLabel = ctx?.bankId ? formatBankLabel(ctx.bankId, ctx.bankName) : null;
    const prof = entry.acousticProfile;
    const contextTooltip = [
      bankLabel ? `Bank: ${bankLabel}` : null,
      primaryEventName
        ? `Event: ${primaryEventName}`
        : primaryEventId
          ? `Event: ${formatHexId(primaryEventId)} (${primaryEventId})`
          : null,
      ctx?.parentContainerId
        ? `Container: ${formatContainerKind(ctx.parentContainerType)} #${ctx.parentContainerId}${ctx.siblingCount ? ` (${ctx.siblingCount} variations)` : ''}`
        : null,
      ctx?.busName ? `Bus: ${ctx.busName}` : ctx?.busId ? `Bus: ${formatHexId(ctx.busId)}` : null,
      prof
        ? `Peak ${prof.peakDb} dBFS • RMS ${prof.rmsDb} dBFS • Crest ${prof.crestDb} dB • Attack ${Math.round(prof.attackRatio * 100)}%`
        : null,
    ]
      .filter(Boolean)
      .join('\n');

    return (
      <div
        className={[
          'track-row',
          showSignalColumn ? 'track-row-signal' : '',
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
        <div className="col-cue" title={contextTooltip || undefined}>
          {isModified ? (
            <div className="mod-label truncate">
              <span className="badge badge-mod">REPLACED</span>
              <span className="truncate">{entry.replacementName}</span>
            </div>
          ) : (
            <div className="cue-primary truncate">
              {entry.cueName ||
                primaryEventName ||
                (primaryEventId ? (
                  <span className="ctx-event-id">Event {formatHexId(primaryEventId)}</span>
                ) : bankLabel ? (
                  <span className="muted-text">{bankLabel}</span>
                ) : (
                  <span className="muted-text">Drop .wav / .ogg / .mp3 / .wem here to replace</span>
                ))}
            </div>
          )}
          {(ctx?.parentContainerId || bankLabel || primaryEventId || (prof && prof.tag !== 'general')) && (
            <div className="ctx-pills">
              {ctx?.parentContainerId && (
                <button
                  type="button"
                  className="ctx-pill ctx-pill-sibling"
                  title={`Show all ${ctx.siblingCount ?? 1} variation(s) in ${formatContainerKind(ctx.parentContainerType)} #${ctx.parentContainerId}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onPivotContext?.({
                      kind: 'container',
                      id: ctx.parentContainerId!,
                      label: `${formatContainerKind(ctx.parentContainerType)} #${ctx.parentContainerId}`,
                    });
                  }}
                >
                  <GitBranch size={10} />
                  <span>
                    {formatContainerKind(ctx.parentContainerType)} #{ctx.parentContainerId}
                    {ctx.siblingCount && ctx.siblingCount > 1 ? ` (${ctx.siblingCount})` : ''}
                  </span>
                </button>
              )}
              {primaryEventId && (
                <button
                  type="button"
                  className="ctx-pill ctx-pill-event"
                  title="Filter tracks triggered by this Event"
                  onClick={(e) => {
                    e.stopPropagation();
                    onPivotContext?.({
                      kind: 'event',
                      id: primaryEventId,
                      label: primaryEventName ?? `Event ${formatHexId(primaryEventId)}`,
                    });
                  }}
                >
                  <span className="truncate">
                    {primaryEventName ?? `Ev ${formatHexId(primaryEventId)}`}
                  </span>
                </button>
              )}
              {bankLabel && <span className="ctx-pill ctx-pill-bank truncate">{bankLabel}</span>}
              {prof && prof.tag !== 'general' && (
                <span className={`ctx-pill badge-tag-${prof.tag}`}>
                  {formatAcousticTag(prof.tag)}
                </span>
              )}
            </div>
          )}
        </div>
        <div className="col-lang truncate muted-small">{entry.language}</div>
        <div className="col-codec">
          <span className={`badge badge-${entry.codec}`}>{codecLabel(entry.codec)}</span>
          <span className="ch-chip mono">{formatChannels(entry.channels)}</span>
        </div>
        <div className="col-dur mono muted-small">{formatDuration(entry.durationSec)}</div>
        <div className="col-size mono muted-small">
          {formatBytes(entry.replacementSize ?? entry.size)}
        </div>
        {showSignalColumn && (
          <div
            className="col-signal mono muted-small"
            title={
              prof
                ? `Peak ${prof.peakDb} dBFS • RMS ${prof.rmsDb} dBFS • Crest ${prof.crestDb} dB • Attack ${Math.round(prof.attackRatio * 100)}%`
                : 'Not analyzed yet'
            }
          >
            {prof ? (
              <>
                <span className={prof.crestDb >= 12.5 ? 'text-accent' : ''}>
                  {prof.crestDb.toFixed(1)}dB
                </span>
                <div className="id-hex">{prof.peakDb.toFixed(0)}dBFS</div>
              </>
            ) : (
              '—'
            )}
          </div>
        )}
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
