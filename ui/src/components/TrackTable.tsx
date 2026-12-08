import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Search, X } from 'lucide-react';
import { AcousticTag, AudioEntry } from '../../shared/types';
import { TrackRow } from './TrackRow';
import { TrackGroupRow } from './TrackGroupRow';
import { nextSortState, sortAudioEntries, SortField, SortState } from '../trackSorting';
import {
  computeScrollTopForRow,
  getAdjacentVirtualTrack,
  KeyboardTargetLike,
  shouldInterceptTrackTabKey,
} from '../trackNavigation';
import {
  buildVirtualTrackRows,
  ChannelFilterMode,
  collectBankFilterOptions,
  ContextPivotFilter,
  DurationPreset,
  filterAudioEntries,
  GroupByMode,
} from '../trackGrouping';

interface TrackTableProps {
  entries: AudioEntry[];
  selectedUids: Set<string>;
  activeEntryUid: string | null;
  canRepack: boolean;
  keyboardBlocked?: boolean;
  onVisibleUidsChange?: (uids: string[]) => void;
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
  onVisibleUidsChange,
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
  const [channelFilter, setChannelFilter] = useState<ChannelFilterMode>('all');
  const [durationPreset, setDurationPreset] = useState<DurationPreset>('all');
  const [bankFilter, setBankFilter] = useState('all');
  const [acousticTagFilter, setAcousticTagFilter] = useState<'all' | AcousticTag>('all');
  const [groupBy, setGroupBy] = useState<GroupByMode>('flat');
  const [pivot, setPivot] = useState<ContextPivotFilter | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [onlyModified, setOnlyModified] = useState(false);
  const [sortState, setSortState] = useState<SortState>({ field: null, direction: 'asc' });
  const [dragOverUid, setDragOverUid] = useState<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const focusRafRef = useRef<number | null>(null);

  const archiveKey = entries[0]?.archiveId ?? '';
  useEffect(() => {
    setBankFilter('all');
    setPivot(null);
    setCollapsedGroups(new Set());
    setAcousticTagFilter('all');
  }, [archiveKey]);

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

  const bankOptions = useMemo(() => collectBankFilterOptions(entries), [entries]);
  const hasProfiledEntries = useMemo(
    () => entries.some((e) => Boolean(e.acousticProfile)),
    [entries]
  );

  const filtered = useMemo(
    () =>
      filterAudioEntries(entries, {
        query,
        codecFilter,
        langFilter,
        onlyModified,
        channelFilter,
        durationPreset,
        bankFilter,
        acousticTagFilter,
        pivot,
      }),
    [
      entries,
      query,
      codecFilter,
      langFilter,
      onlyModified,
      channelFilter,
      durationPreset,
      bankFilter,
      acousticTagFilter,
      pivot,
    ]
  );

  const sorted = useMemo(
    () => sortAudioEntries(filtered, sortState.field, sortState.direction),
    [filtered, sortState]
  );

  const virtualRows = useMemo(
    () => buildVirtualTrackRows(sorted, groupBy, collapsedGroups),
    [sorted, groupBy, collapsedGroups]
  );

  useEffect(() => {
    onVisibleUidsChange?.(sorted.map((e) => e.uid));
  }, [sorted, onVisibleUidsChange]);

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
        totalRows: virtualRows.length,
        paddingRows: 1,
      });
      if (nextTop !== container.scrollTop) {
        container.scrollTop = nextTop;
        setScrollTop(nextTop);
      }
    },
    [virtualRows.length]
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
      const next = getAdjacentVirtualTrack(virtualRows, activeEntryUid, step);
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
    sorted.length,
    virtualRows,
    activeEntryUid,
    scrollRowIntoView,
    onPlayEntry,
    focusPlayButtonForUid,
  ]);

  const handleSortClick = (field: SortField) => {
    setSortState((prev) => nextSortState(prev, field));
  };

  const handleToggleCollapse = useCallback((groupKey: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      next.has(groupKey) ? next.delete(groupKey) : next.add(groupKey);
      return next;
    });
  }, []);

  const handlePivotContext = useCallback((nextPivot: ContextPivotFilter) => {
    setPivot(nextPivot);
    if (containerRef.current) {
      containerRef.current.scrollTop = 0;
      setScrollTop(0);
    }
  }, []);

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
  const endIdx = Math.min(virtualRows.length, startIdx + Math.ceil(viewH / ROW_HEIGHT) + 18);
  const visible = virtualRows.slice(startIdx, endIdx);

  return (
    <div className="track-section">
      <div className="filter-bar">
        <div className="filter-row">
          <div className="search-wrap">
            <Search size={15} className="muted-icon" />
            <input
              type="text"
              className="search-input"
              placeholder="Search Wwise ID, hex, Event, Bank, Container, Cue, or replacement..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {bankOptions.length > 0 && (
            <select
              className="filter-select filter-bank-select"
              value={bankFilter}
              onChange={(e) => setBankFilter(e.target.value)}
              title="Filter by SoundBank (sorted by track count)"
            >
              <option value="all">All Banks ({bankOptions.length})</option>
              {bankOptions.map((b) => (
                <option key={b.bankId} value={String(b.bankId)}>
                  {b.label} — {b.count}
                </option>
              ))}
            </select>
          )}
          <select
            className="filter-select"
            value={groupBy}
            onChange={(e) => {
              setGroupBy(e.target.value as GroupByMode);
              setCollapsedGroups(new Set());
            }}
            title="Group tracks by Wwise hierarchy"
          >
            <option value="flat">Group: Flat</option>
            <option value="bank">Group: Bank</option>
            <option value="container">Group: Container</option>
            <option value="event">Group: Event</option>
          </select>
          <span className="filter-count">
            {filtered.length.toLocaleString()} / {entries.length.toLocaleString()} tracks
          </span>
        </div>

        <div className="filter-row filter-row-secondary">
          <div className="pill-group" role="group" aria-label="Channel filter">
            {(
              [
                ['all', 'All Ch'],
                ['mono', 'Mono'],
                ['stereo', 'Stereo'],
                ['multi', '3+ch'],
              ] as Array<[ChannelFilterMode, string]>
            ).map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                className={`mini-pill ${channelFilter === val ? 'active' : ''}`}
                onClick={() => setChannelFilter(val)}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="pill-group" role="group" aria-label="Duration presets">
            {(
              [
                ['all', 'Any Time'],
                ['foley', '<0.5s Foley'],
                ['shot', '0.5–2.5s Shots'],
                ['medium', '2.5–8s'],
                ['loop', '>8s Loops'],
              ] as Array<[DurationPreset, string]>
            ).map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                className={`mini-pill ${durationPreset === val ? 'active' : ''}`}
                onClick={() => setDurationPreset(val)}
              >
                {lbl}
              </button>
            ))}
          </div>

          <select
            className="filter-select filter-select-sm"
            value={codecFilter}
            onChange={(e) => setCodecFilter(e.target.value)}
          >
            <option value="all">All Codecs</option>
            <option value="vorbis">Vorbis</option>
            <option value="opus">Opus</option>
            <option value="pcm">PCM</option>
            <option value="adpcm">ADPCM</option>
            <option value="ptadpcm">PTADPCM</option>
          </select>

          {languages.length > 1 && (
            <select
              className="filter-select filter-select-sm"
              value={langFilter}
              onChange={(e) => setLangFilter(e.target.value)}
            >
              <option value="all">All Folders ({languages.length})</option>
              {languages.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          )}

          {hasProfiledEntries && (
            <select
              className="filter-select filter-select-sm"
              value={acousticTagFilter}
              onChange={(e) => setAcousticTagFilter(e.target.value as 'all' | AcousticTag)}
            >
              <option value="all">All Signals</option>
              <option value="shot-impact">Shot / Impact</option>
              <option value="transient-foley">Short Foley</option>
              <option value="loop-ambience">Sustained / Loop</option>
              <option value="general">General</option>
            </select>
          )}

          <label className="chip-toggle chip-toggle-sm">
            <input
              type="checkbox"
              checked={onlyModified}
              onChange={(e) => setOnlyModified(e.target.checked)}
            />
            <span>Modified</span>
          </label>

          {pivot && (
            <button
              type="button"
              className="pivot-chip"
              onClick={() => setPivot(null)}
              title="Clear isolated group filter"
            >
              <span>{pivot.label}</span>
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      <div className={`table-header-row ${hasProfiledEntries ? 'track-row-signal' : ''}`}>
        <div className="col-check">
          <input
            type="checkbox"
            checked={allSelected}
            onChange={(e) => onToggleSelectAll(sorted.map((x) => x.uid), e.target.checked)}
          />
        </div>
        <div className="col-play" />
        {renderSortHeader('id', 'Wwise ID', 'col-id')}
        {renderSortHeader('context', 'Context / Cue / Replacement', 'col-cue')}
        {renderSortHeader('language', 'Folder', 'col-lang')}
        {renderSortHeader('codec', 'Codec / Ch', 'col-codec')}
        {renderSortHeader('duration', 'Time', 'col-dur')}
        {renderSortHeader('size', 'Size', 'col-size')}
        {hasProfiledEntries && renderSortHeader('signal', 'Crest', 'col-signal')}
        {renderSortHeader('modified', 'Edit', 'col-actions')}
      </div>

      <div
        ref={containerRef}
        className="table-scroll"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        <div style={{ height: virtualRows.length * ROW_HEIGHT, position: 'relative' }}>
          <div style={{ transform: `translateY(${startIdx * ROW_HEIGHT}px)` }}>
            {visible.map((row) =>
              row.kind === 'header' ? (
                <TrackGroupRow
                  key={`grp::${row.groupKey}`}
                  rowHeight={ROW_HEIGHT}
                  groupKey={row.groupKey}
                  title={row.title}
                  subtitle={row.subtitle}
                  count={row.count}
                  collapsed={row.collapsed}
                  allSelected={
                    row.trackUids.length > 0 && row.trackUids.every((u) => selectedUids.has(u))
                  }
                  someSelected={row.trackUids.some((u) => selectedUids.has(u))}
                  onToggleCollapse={handleToggleCollapse}
                  onToggleSelectGroup={(checked) => onToggleSelectAll(row.trackUids, checked)}
                />
              ) : (
                <TrackRow
                  key={row.entry.uid}
                  entry={row.entry}
                  rowHeight={ROW_HEIGHT}
                  isSelected={selectedUids.has(row.entry.uid)}
                  isActive={activeEntryUid === row.entry.uid}
                  isDropTarget={dragOverUid === row.entry.uid}
                  canRepack={canRepack}
                  showSignalColumn={hasProfiledEntries}
                  onToggleSelect={onToggleSelect}
                  onPlay={onPlayEntry}
                  onPivotContext={handlePivotContext}
                  onDragOver={(uid) => dragOverUid !== uid && setDragOverUid(uid)}
                  onDragLeave={(uid) => dragOverUid === uid && setDragOverUid(null)}
                  onDropFile={onDropReplacementOnRow}
                  onPickReplacement={onPickReplacementForRow}
                  onClearReplacement={onClearReplacement}
                />
              )
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
