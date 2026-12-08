import { AudioEntry, WemCodec } from '../shared/types';

export const REPLACEMENT_AUDIO_EXTS = new Set([
  '.wav',
  '.ogg',
  '.mp3',
  '.flac',
  '.m4a',
  '.aac',
  '.opus',
  '.wem',
]);

export function isFileDragEvent(types: ArrayLike<string> | null | undefined): boolean {
  if (!types) return false;
  for (let i = 0; i < types.length; i++) {
    if (types[i] === 'Files') return true;
  }
  return false;
}

export function isReplacementAudioFileName(fileName: string): boolean {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0 || dot === fileName.length - 1) return false;
  return REPLACEMENT_AUDIO_EXTS.has(fileName.slice(dot).toLowerCase());
}

export function canAcceptRowDragOver(
  dataTransfer:
    | {
        types?: ArrayLike<string> | null;
        items?: ArrayLike<{ kind: string }> | null;
      }
    | null
    | undefined
): boolean {
  if (!dataTransfer || !isFileDragEvent(dataTransfer.types)) return false;
  const items = dataTransfer.items;
  if (items && items.length > 0) {
    return items.length === 1 && items[0].kind === 'file';
  }
  return true;
}

export function isSingleRowReplacementDrop(
  files: ArrayLike<{ name: string }> | null | undefined
): boolean {
  if (!files || files.length !== 1) return false;
  return isReplacementAudioFileName(files[0].name);
}

export interface PendingReplacement {
  archiveId: string;
  archiveName: string;
  entryUid: string;
  entryId: number;
  entryIdHex: string;
  cueName: string;
  parentBankId?: number;
  codec: WemCodec;
  originalSize: number;
  existingReplacementName: string | null;
  existingReplacementSize: number | null;
  sourcePath: string;
  sourceName: string;
  sourceSize: number;
}

export function createPendingReplacement(
  entry: AudioEntry,
  sourcePath: string,
  sourceName: string,
  sourceSize: number
): PendingReplacement {
  return {
    archiveId: entry.archiveId,
    archiveName: entry.archiveName,
    entryUid: entry.uid,
    entryId: entry.id,
    entryIdHex: entry.idHex,
    cueName: entry.cueName,
    parentBankId: entry.parentBankId,
    codec: entry.codec,
    originalSize: entry.size,
    existingReplacementName: entry.replacementName,
    existingReplacementSize: entry.replacementSize,
    sourcePath,
    sourceName,
    sourceSize,
  };
}

export type OverwriteDecision = 'yes' | 'no' | 'yes-all' | 'no-all';

export interface OverwriteBatchState {
  queue: PendingReplacement[];
  index: number;
  appliedCount: number;
  skippedCount: number;
}

export interface OverwriteResolution {
  nextState: OverwriteBatchState | null;
  toApply: PendingReplacement[];
  completedSummary: {
    appliedCount: number;
    skippedCount: number;
    totalCount: number;
    lastApplied: PendingReplacement | null;
    lastSkipped: PendingReplacement | null;
  } | null;
}

export function enqueueOverwriteItems(
  current: OverwriteBatchState | null,
  items: PendingReplacement[]
): OverwriteBatchState | null {
  if (items.length === 0) return current;
  if (!current) {
    return {
      queue: [...items],
      index: 0,
      appliedCount: 0,
      skippedCount: 0,
    };
  }
  return {
    ...current,
    queue: [...current.queue, ...items],
  };
}

export function resolveOverwriteDecision(
  state: OverwriteBatchState,
  decision: OverwriteDecision
): OverwriteResolution {
  const current = state.queue[state.index];
  if (!current) {
    return {
      nextState: null,
      toApply: [],
      completedSummary: {
        appliedCount: state.appliedCount,
        skippedCount: state.skippedCount,
        totalCount: state.queue.length,
        lastApplied: null,
        lastSkipped: null,
      },
    };
  }

  if (decision === 'yes-all') {
    const remaining = state.queue.slice(state.index);
    return {
      nextState: null,
      toApply: remaining,
      completedSummary: {
        appliedCount: state.appliedCount + remaining.length,
        skippedCount: state.skippedCount,
        totalCount: state.queue.length,
        lastApplied: remaining[remaining.length - 1] ?? null,
        lastSkipped: null,
      },
    };
  }

  if (decision === 'no-all') {
    const remainingCount = state.queue.length - state.index;
    return {
      nextState: null,
      toApply: [],
      completedSummary: {
        appliedCount: state.appliedCount,
        skippedCount: state.skippedCount + remainingCount,
        totalCount: state.queue.length,
        lastApplied: null,
        lastSkipped: current,
      },
    };
  }

  const accepted = decision === 'yes';
  const nextIndex = state.index + 1;
  const nextAppliedCount = state.appliedCount + (accepted ? 1 : 0);
  const nextSkippedCount = state.skippedCount + (accepted ? 0 : 1);
  const toApply = accepted ? [current] : [];

  if (nextIndex >= state.queue.length) {
    return {
      nextState: null,
      toApply,
      completedSummary: {
        appliedCount: nextAppliedCount,
        skippedCount: nextSkippedCount,
        totalCount: state.queue.length,
        lastApplied: accepted ? current : null,
        lastSkipped: accepted ? null : current,
      },
    };
  }

  return {
    nextState: {
      queue: state.queue,
      index: nextIndex,
      appliedCount: nextAppliedCount,
      skippedCount: nextSkippedCount,
    },
    toApply,
    completedSummary: null,
  };
}
