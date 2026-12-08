import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Search } from 'lucide-react';
import { AudioEntry } from '../../shared/types';
import { TrackRow } from './TrackRow';
import { nextSortState, sortAudioEntries, SortField, SortState } from '../trackSorting';
import {
  computeScrollTopForRow,
  getAdjacentTrackEntry,
  KeyboardTargetLike,
  shouldInterceptTrackTabKey,
} from '../trackNavigation';

interface TrackTableProps {
  entries: AudioEntry[];
  selectedUids: Set<string>;
  activeEntryUid: string | null;
  canRepack: boolean;
  keyboardBlocked?: boolean;
  onToggleSelect: (uid: string) => void;
  onToggleSelectAll: (uids: string[], checked: boolean) => void;
  onPlayEntry: (entry: AudioEntry, options?: { debounceMs?: number }) => void;
  onRowDragActiveChange?: (active: boolean) => void;
  onDropReplacementOnRow: (
    entry: AudioEntry,
    filePath: string,
    fileName: string,
    fileSize: number
  ) => void;
  onPickReplacementForRow: (entry: AudioEntry) => void;
  onClearReplacement: (uid: string) => void;
}

const ROW_HEIGHT = 44;

export const TrackTable: React.FC<TrackTableProps> = ({
  entries,
  selectedUids,
  activeEntryUid,
  canRepack,
  keyboardBlocked = false,
  onToggleSelect,
  onToggleSelectAll,
  onPlayEntry,
  onRowDragActiveChange,
  onDropReplacementOnRow,
  onPickReplacementForRow,
  onClearReplacement,
}) => {
  const [query, setQuery] = useState('');
  const [codecFilter, setCodecFilter] = useState('all');
  const [langFilter, setLangFilter] = useState('all');
  const [onlyModified, setOnlyModified] = useState(false);
  const [sortState, setSortState] = useState<SortState>({ field: null, direction: 'asc' });
  const [dragOverUid, setDragOverUid] = useState<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const focusRafRef = useRef<number | null>(null);

  useEffect(() => {
    onRowDragActiveChange?.(dragOverUid !== null);
  }, [dragOverUid, onRowDragActiveChange]);

  useEffect(() => {
    const clearRowDrag = () => setDragOverUid(null);
    window.addEventListener('drop', clearRowDrag, true);
    window.addEventListener('dragend', clearRowDrag, true);
    window.addEventListener('blur', clearRowDrag);
    return () => {
      window.removeEventListener('drop', clearRowDrag, true);
      window.removeEventListener('dragend', clearRowDrag, true);
      window.removeEventListener('blur', clearRowDrag);
      onRowDragActiveChange?.(false);
    };
  }, [onRowDragActiveChange]);

  const languages = useMemo(
    () => Array.from(new Set(entries.map((e) => e.language))).sort(),
    [entries]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (onlyModified && !e.replacementPath) return false;
      if (codecFilter !== 'all' && e.codec !== codecFilter) return false;
      if (langFilter !== 'all' && e.language !== langFilter) return false;
      if (!q) return true;
      return (
        String(e.id).includes(q) ||
        e.idHex.toLowerCase().includes(q) ||
        e.cueName.toLowerCase().includes(q) ||
        e.language.toLowerCase().includes(q) ||
        (e.replacementName ?? '').toLowerCase().includes(q)
      );
    });
  }, [entries, query, codecFilter, langFilter, onlyModified]);

  const sorted = useMemo(
    () => sortAudioEntries(filtered, sortState.field, sortState.direction),
    [filtered, sortState]
  );

  const hasActiveTrackInArchive = useMemo(
    () => Boolean(activeEntryUid && entries.some((e) => e.uid === activeEntryUid)),
    [entries, activeEntryUid]
  );

  const scrollRowIntoView = useCallback(
    (rowIndex: number) => {
      const container = containerRef.current;
      if (!container) return;
      const nextTop = computeScrollTopForRow({
        rowIndex,
        rowHeight: ROW_HEIGHT,
        currentScrollTop: container.scrollTop,
        viewportHeight: container.clientHeight || 520,
        totalRows: sorted.length,
        paddingRows: 1,
      });
      if (nextTop !== container.scrollTop) {
        container.scrollTop = nextTop;
        setScrollTop(nextTop);
      }
    },
    [sorted.length]
  );

  const focusPlayButtonForUid = useCallback((uid: string) => {
    if (focusRafRef.current !== null) {
      window.cancelAnimationFrame(focusRafRef.current);
    }
    focusRafRef.current = window.requestAnimationFrame(() => {
      focusRafRef.current = null;
      const container = containerRef.current;
      if (!container) return;
      const buttons = container.querySelectorAll<HTMLButtonElement>('button[data-track-play-uid]');
      for (const btn of buttons) {
        if (btn.dataset.trackPlayUid === uid) {
          btn.focus({ preventScroll: true });
          break;
        }
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      if (focusRafRef.current !== null) {
        window.cancelAnimationFrame(focusRafRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        !shouldInterceptTrackTabKey({
          key: e.key,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          metaKey: e.metaKey,
          keyboardBlocked,
          hasActiveTrackInArchive,
          visibleTrackCount: sorted.length,
          target: e.target as KeyboardTargetLike | null,
        })
      ) {
        return;
      }

      const step = e.shiftKey ? -1 : 1;
      const next = getAdjacentTrackEntry(sorted, activeEntryUid, step);
      if (!next) return;

      e.preventDefault();
      scrollRowIntoView(next.index);
      onPlayEntry(next.entry, e.repeat ? { debounceMs: 90 } : undefined);
      focusPlayButtonForUid(next.entry.uid);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    keyboardBlocked,
    hasActiveTrackInArchive,
    sorted,
    activeEntryUid,
    scrollRowIntoView,
    onPlayEntry,
    focusPlayButtonForUid,
  ]);

  const handleSortClick = (field: SortField) => {
    setSortState((prev) => nextSortState(prev, field));
  };

  const renderSortHeader = (field: SortField, label: string, className: string) => {
    const active = sortState.field === field;
    const ariaSort = active
      ? sortState.direction === 'asc'
        ? 'ascending'
        : 'descending'
      : 'none';
    return (
      <div className={className} role="columnheader" aria-sort={ariaSort}>
        <button
          type="button"
          className={`col-sort-btn ${active ? 'col-sort-active' : ''}`}
          onClick={() => handleSortClick(field)}
          title={`Sort by ${label}`}
        >
          <span className="truncate">{label}</span>
          {active ? (
            sortState.direction === 'asc' ? (
              <ArrowUp size={12} className="sort-icon" />
            ) : (
              <ArrowDown size={12} className="sort-icon" />
            )
          ) : (
            <ArrowUpDown size={11} className="sort-icon sort-icon-idle" />
          )}
        </button>
      </div>
    );
  };

  const allSelected = sorted.length > 0 && sorted.every((e) => selectedUids.has(e.uid));
  const viewH = containerRef.current?.clientHeight || 520;
  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 8);
  const endIdx = Math.min(sorted.length, startIdx + Math.ceil(viewH / ROW_HEIGHT) + 18);
  const visible = sorted.slice(startIdx, endIdx);

  return (
    <div className="track-section">
      <div className="filter-bar">
        <div className="search-wrap">
          <Search size={15} className="muted-icon" />
          <input
            type="text"
            className="search-input"
            placeholder="Filter by Wwise ID, hex, cue name, or replacement..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <select className="filter-select" value={codecFilter} onChange={(e) => setCodecFilter(e.target.value)}>
          <option value="all">All Codecs</option>
          <option value="vorbis">Vorbis</option>
          <option value="opus">Opus</option>
          <option value="pcm">PCM</option>
          <option value="adpcm">ADPCM</option>
          <option value="ptadpcm">PTADPCM</option>
        </select>
        {languages.length > 1 && (
          <select className="filter-select" value={langFilter} onChange={(e) => setLangFilter(e.target.value)}>
            <option value="all">All Folders ({languages.length})</option>
            {languages.map((l) => (
              <option key={l} value={l}>{l}</option>
            ))}
          </select>
        )}
        <label className="chip-toggle">
          <input type="checkbox" checked={onlyModified} onChange={(e) => setOnlyModified(e.target.checked)} />
          <span>Modified Only</span>
        </label>
        <span className="filter-count">
          {filtered.length.toLocaleString()} / {entries.length.toLocaleString()} tracks
        </span>
      </div>

      <div className="table-header-row">
        <div className="col-check">
          <input
            type="checkbox"
            checked={allSelected}
            onChange={(e) => onToggleSelectAll(sorted.map((x) => x.uid), e.target.checked)}
          />
        </div>
        <div className="col-play" />
        {renderSortHeader('id', 'Wwise ID', 'col-id')}
        {renderSortHeader('cue', 'Cue / Replacement (Drop audio on row)', 'col-cue')}
        {renderSortHeader('language', 'Folder', 'col-lang')}
        {renderSortHeader('codec', 'Codec', 'col-codec')}
        {renderSortHeader('duration', 'Time', 'col-dur')}
        {renderSortHeader('size', 'Size', 'col-size')}
        {renderSortHeader('modified', 'Edit', 'col-actions')}
      </div>

      <div
        ref={containerRef}
        className="table-scroll"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        <div style={{ height: sorted.length * ROW_HEIGHT, position: 'relative' }}>
          <div style={{ transform: `translateY(${startIdx * ROW_HEIGHT}px)` }}>
            {visible.map((entry) => (
              <TrackRow
                key={entry.uid}
                entry={entry}
                rowHeight={ROW_HEIGHT}
                isSelected={selectedUids.has(entry.uid)}
                isActive={activeEntryUid === entry.uid}
                isDropTarget={dragOverUid === entry.uid}
                canRepack={canRepack}
                onToggleSelect={onToggleSelect}
                onPlay={onPlayEntry}
                onDragOver={(uid) => dragOverUid !== uid && setDragOverUid(uid)}
                onDragLeave={(uid) => dragOverUid === uid && setDragOverUid(null)}
                onDropFile={onDropReplacementOnRow}
                onPickReplacement={onPickReplacementForRow}
                onClearReplacement={onClearReplacement}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
