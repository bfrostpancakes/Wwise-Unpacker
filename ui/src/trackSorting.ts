import { AudioEntry } from '../shared/types';

export type SortField =
  | 'id'
  | 'cue'
  | 'context'
  | 'language'
  | 'codec'
  | 'channels'
  | 'duration'
  | 'size'
  | 'signal'
  | 'modified';

export type SortDirection = 'asc' | 'desc';

export interface SortState {
  field: SortField | null;
  direction: SortDirection;
}

/**
 * 3-step sort toggle: clicking a new column starts at 'asc';
 * clicking the active column cycles 'asc' -> 'desc' -> cleared (original archive order).
 */
export function nextSortState(current: SortState, clickedField: SortField): SortState {
  if (current.field !== clickedField) {
    return { field: clickedField, direction: 'asc' };
  }
  if (current.direction === 'asc') {
    return { field: clickedField, direction: 'desc' };
  }
  return { field: null, direction: 'asc' };
}

function compareStrings(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export function sortAudioEntries(
  entries: AudioEntry[],
  field: SortField | null,
  direction: SortDirection
): AudioEntry[] {
  if (!field) return entries;

  const mult = direction === 'asc' ? 1 : -1;
  return [...entries].sort((a, b) => {
    let cmp = 0;

    switch (field) {
      case 'id':
        cmp = a.id - b.id;
        break;

      case 'cue': {
        const aText = (a.replacementName || a.cueName || '').trim();
        const bText = (b.replacementName || b.cueName || '').trim();
        if (!aText && !bText) cmp = 0;
        else if (!aText) return 1; // Keep unnamed rows at bottom regardless of direction
        else if (!bText) return -1;
        else cmp = compareStrings(aText, bText);
        break;
      }

      case 'context': {
        const contextText = (e: AudioEntry): string => {
          const ctx = e.wwiseContext;
          if (!ctx) return '';
          if (ctx.eventNames?.[0]) return ctx.eventNames[0];
          if (ctx.bankName) return ctx.bankName;
          if (ctx.eventIds?.[0]) return `Event_${ctx.eventIds[0]}`;
          if (ctx.parentContainerId) return `Grp_${ctx.parentContainerId}`;
          if (ctx.bankId) return `Bank_${ctx.bankId}`;
          return '';
        };
        const aText = contextText(a);
        const bText = contextText(b);
        if (!aText && !bText) cmp = 0;
        else if (!aText) return 1; // Keep unlinked tracks at bottom regardless of direction
        else if (!bText) return -1;
        else cmp = compareStrings(aText, bText);
        break;
      }

      case 'language':
        cmp = compareStrings(a.language, b.language);
        break;

      case 'codec':
        cmp = compareStrings(a.codec, b.codec);
        break;

      case 'channels':
        cmp = (a.channels || 0) - (b.channels || 0);
        break;

      case 'duration': {
        const aDur = a.durationSec;
        const bDur = b.durationSec;
        if (aDur === null && bDur === null) cmp = 0;
        else if (aDur === null) return 1; // Keep unknown durations at bottom in both asc & desc
        else if (bDur === null) return -1;
        else cmp = aDur - bDur;
        break;
      }

      case 'size': {
        const aSize = a.replacementSize ?? a.size;
        const bSize = b.replacementSize ?? b.size;
        cmp = aSize - bSize;
        break;
      }

      case 'signal': {
        const aCrest = a.acousticProfile?.crestDb ?? null;
        const bCrest = b.acousticProfile?.crestDb ?? null;
        if (aCrest === null && bCrest === null) cmp = 0;
        else if (aCrest === null) return 1; // Keep unanalyzed tracks at bottom in both asc & desc
        else if (bCrest === null) return -1;
        else {
          cmp = aCrest - bCrest;
          if (cmp === 0) {
            cmp = (a.acousticProfile?.peakDb ?? -96) - (b.acousticProfile?.peakDb ?? -96);
          }
        }
        break;
      }

      case 'modified': {
        const aMod = a.replacementPath ? 1 : 0;
        const bMod = b.replacementPath ? 1 : 0;
        cmp = aMod - bMod;
        break;
      }
    }

    if (cmp !== 0) return cmp * mult;
    return a.id - b.id;
  });
}
