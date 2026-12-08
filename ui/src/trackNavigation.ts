import { AudioEntry } from '../shared/types';

export interface KeyboardTargetLike {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
}

export interface TrackTabInterceptParams {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  keyboardBlocked: boolean;
  hasActiveTrackInArchive: boolean;
  visibleTrackCount: number;
  target: KeyboardTargetLike | null;
}

export interface AdjacentTrackResult {
  entry: AudioEntry;
  index: number;
}

export type VirtualTrackRow =
  | {
      kind: 'header';
      groupKey: string;
      title: string;
      subtitle: string;
      count: number;
      trackUids: string[];
      collapsed: boolean;
    }
  | {
      kind: 'track';
      entry: AudioEntry;
    };

export interface RowScrollParams {
  rowIndex: number;
  rowHeight: number;
  currentScrollTop: number;
  viewportHeight: number;
  totalRows: number;
  paddingRows?: number;
}

const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'range',
  'button',
  'submit',
  'reset',
]);

/**
 * Returns true when keyboard focus is inside a text/select control where Tab
 * should retain normal form navigation behavior.
 */
export function isEditableOrFilterTarget(target: KeyboardTargetLike | null): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;

  const tag = target.tagName?.toUpperCase();
  if (!tag) return false;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const inputType = (target.type || 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  }
  return false;
}

/**
 * Determines whether a keydown event should be intercepted to play the
 * next/previous track in the package manager track table.
 */
export function shouldInterceptTrackTabKey(params: TrackTabInterceptParams): boolean {
  if (params.key !== 'Tab') return false;
  if (params.ctrlKey || params.altKey || params.metaKey) return false;
  if (params.keyboardBlocked) return false;
  if (!params.hasActiveTrackInArchive) return false;
  if (params.visibleTrackCount <= 0) return false;
  if (isEditableOrFilterTarget(params.target)) return false;
  return true;
}

/**
 * Resolves the next (+1) or previous (-1) track in the currently displayed
 * (filtered and sorted) track list, wrapping around at the boundaries.
 */
export function getAdjacentTrackEntry(
  sortedEntries: AudioEntry[],
  activeEntryUid: string | null,
  step: 1 | -1
): AdjacentTrackResult | null {
  const len = sortedEntries.length;
  if (len === 0) return null;

  const currentIndex = activeEntryUid
    ? sortedEntries.findIndex((e) => e.uid === activeEntryUid)
    : -1;

  if (currentIndex === -1) {
    const index = step === 1 ? 0 : len - 1;
    return { entry: sortedEntries[index], index };
  }

  const index = (currentIndex + step + len) % len;
  return { entry: sortedEntries[index], index };
}

/**
 * Resolves the next (+1) or previous (-1) track inside a virtualized row array
 * that may contain fixed-height group header rows, skipping headers and returning
 * the exact virtual row index for scroll calculations.
 */
export function getAdjacentVirtualTrack(
  rows: VirtualTrackRow[],
  activeEntryUid: string | null,
  step: 1 | -1
): AdjacentTrackResult | null {
  const trackIndices: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].kind === 'track') trackIndices.push(i);
  }
  const len = trackIndices.length;
  if (len === 0) return null;

  const currentPos = activeEntryUid
    ? trackIndices.findIndex((rowIdx) => {
        const r = rows[rowIdx];
        return r.kind === 'track' && r.entry.uid === activeEntryUid;
      })
    : -1;

  const targetPos =
    currentPos === -1 ? (step === 1 ? 0 : len - 1) : (currentPos + step + len) % len;
  const virtualIndex = trackIndices[targetPos];
  const targetRow = rows[virtualIndex];
  if (targetRow.kind !== 'track') return null;

  return { entry: targetRow.entry, index: virtualIndex };
}

/**
 * Computes the minimal scrollTop needed to keep a virtualized row visible
 * inside the scroll viewport with optional lookahead padding.
 */
export function computeScrollTopForRow(params: RowScrollParams): number {
  const { rowIndex, rowHeight, currentScrollTop, viewportHeight, totalRows } = params;
  if (totalRows <= 0 || rowHeight <= 0 || viewportHeight <= 0) {
    return currentScrollTop;
  }

  const maxScrollTop = Math.max(0, totalRows * rowHeight - viewportHeight);
  const clampedIdx = Math.max(0, Math.min(totalRows - 1, rowIndex));
  const rowTop = clampedIdx * rowHeight;
  const rowBottom = rowTop + rowHeight;

  const requestedPad = Math.max(0, params.paddingRows ?? 1) * rowHeight;
  const padPx = Math.min(requestedPad, Math.max(0, (viewportHeight - rowHeight) / 2));

  if (rowTop < currentScrollTop + padPx) {
    return Math.max(0, Math.min(maxScrollTop, rowTop - padPx));
  }

  if (rowBottom > currentScrollTop + viewportHeight - padPx) {
    return Math.max(0, Math.min(maxScrollTop, rowBottom + padPx - viewportHeight));
  }

  return currentScrollTop;
}
