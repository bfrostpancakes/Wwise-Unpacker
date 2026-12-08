import { AcousticTag, AudioEntry } from '../shared/types';
import { formatBankLabel, formatContainerKind, formatHexId } from './formatters';
import { VirtualTrackRow } from './trackNavigation';

export type GroupByMode = 'flat' | 'bank' | 'container' | 'event';
export type ChannelFilterMode = 'all' | 'mono' | 'stereo' | 'multi';
export type DurationPreset = 'all' | 'foley' | 'shot' | 'medium' | 'loop';

export interface ContextPivotFilter {
  kind: 'container' | 'event';
  id: number;
  label: string;
}

export interface TrackFilterCriteria {
  query: string;
  codecFilter: string;
  langFilter: string;
  onlyModified: boolean;
  channelFilter: ChannelFilterMode;
  durationPreset: DurationPreset;
  bankFilter: string;
  acousticTagFilter: 'all' | AcousticTag;
  pivot: ContextPivotFilter | null;
}

export interface BankFilterOption {
  bankId: number;
  label: string;
  count: number;
}

export function collectBankFilterOptions(entries: AudioEntry[]): BankFilterOption[] {
  const counts = new Map<number, { count: number; name?: string }>();
  for (const e of entries) {
    const bankId = e.wwiseContext?.bankId ?? e.parentBankId;
    if (!bankId) continue;
    const prev = counts.get(bankId);
    if (prev) {
      prev.count++;
      if (!prev.name && e.wwiseContext?.bankName) prev.name = e.wwiseContext.bankName;
    } else {
      counts.set(bankId, { count: 1, name: e.wwiseContext?.bankName });
    }
  }
  return Array.from(counts.entries())
    .map(([bankId, info]) => ({
      bankId,
      label: formatBankLabel(bankId, info.name),
      count: info.count,
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export function filterAudioEntries(
  entries: AudioEntry[],
  criteria: TrackFilterCriteria
): AudioEntry[] {
  const q = criteria.query.trim().toLowerCase();
  const targetBankId = criteria.bankFilter !== 'all' ? Number(criteria.bankFilter) : null;

  return entries.filter((e) => {
    if (criteria.onlyModified && !e.replacementPath) return false;
    if (criteria.codecFilter !== 'all' && e.codec !== criteria.codecFilter) return false;
    if (criteria.langFilter !== 'all' && e.language !== criteria.langFilter) return false;

    if (criteria.channelFilter === 'mono' && e.channels !== 1) return false;
    if (criteria.channelFilter === 'stereo' && e.channels !== 2) return false;
    if (criteria.channelFilter === 'multi' && e.channels <= 2) return false;

    if (criteria.durationPreset !== 'all') {
      const d = e.durationSec;
      if (d === null) return false;
      if (criteria.durationPreset === 'foley' && d >= 0.5) return false;
      if (criteria.durationPreset === 'shot' && (d < 0.5 || d > 2.5)) return false;
      if (criteria.durationPreset === 'medium' && (d <= 2.5 || d > 8.0)) return false;
      if (criteria.durationPreset === 'loop' && d <= 8.0) return false;
    }

    const ctx = e.wwiseContext;
    if (targetBankId !== null) {
      const entryBankId = ctx?.bankId ?? e.parentBankId;
      if (entryBankId !== targetBankId) return false;
    }

    if (criteria.acousticTagFilter !== 'all' && e.acousticProfile?.tag !== criteria.acousticTagFilter) {
      return false;
    }

    if (criteria.pivot) {
      if (criteria.pivot.kind === 'container' && ctx?.parentContainerId !== criteria.pivot.id) {
        return false;
      }
      if (criteria.pivot.kind === 'event' && !ctx?.eventIds?.includes(criteria.pivot.id)) {
        return false;
      }
    }

    if (!q) return true;

    if (
      String(e.id).includes(q) ||
      e.idHex.toLowerCase().includes(q) ||
      e.cueName.toLowerCase().includes(q) ||
      e.language.toLowerCase().includes(q) ||
      (e.replacementName ?? '').toLowerCase().includes(q)
    ) {
      return true;
    }

    if (ctx) {
      if (ctx.bankName?.toLowerCase().includes(q)) return true;
      if (
        ctx.bankId &&
        (String(ctx.bankId).includes(q) || formatHexId(ctx.bankId).toLowerCase().includes(q))
      ) {
        return true;
      }
      if (ctx.parentContainerId && String(ctx.parentContainerId).includes(q)) return true;
      if (ctx.busName?.toLowerCase().includes(q)) return true;
      if (ctx.eventNames?.some((n) => n.toLowerCase().includes(q))) return true;
      if (
        ctx.eventIds?.some(
          (id) => String(id).includes(q) || formatHexId(id).toLowerCase().includes(q)
        )
      ) {
        return true;
      }
    }

    return false;
  });
}

export function buildVirtualTrackRows(
  sortedEntries: AudioEntry[],
  groupBy: GroupByMode,
  collapsedGroups: Set<string>
): VirtualTrackRow[] {
  if (groupBy === 'flat') {
    return sortedEntries.map((entry) => ({ kind: 'track', entry }));
  }

  const groups = new Map<
    string,
    { title: string; subtitle: string; entries: AudioEntry[]; sortWeight: number }
  >();

  for (const entry of sortedEntries) {
    const ctx = entry.wwiseContext;
    let key = 'ungrouped';
    let title = 'Ungrouped / Loose Tracks';
    let subtitle = 'No matching Wwise hierarchy link';
    let sortWeight = 1;

    if (groupBy === 'bank') {
      const bankId = ctx?.bankId ?? entry.parentBankId;
      if (bankId) {
        key = `bank:${bankId}`;
        title = formatBankLabel(bankId, ctx?.bankName);
        subtitle = ctx?.bankName ? `ID ${bankId} (${formatHexId(bankId)})` : `Bank ID ${bankId}`;
        sortWeight = 0;
      }
    } else if (groupBy === 'container') {
      if (ctx?.parentContainerId) {
        key = `cntr:${ctx.parentContainerId}`;
        const kindLabel = formatContainerKind(ctx.parentContainerType);
        const evLabel =
          ctx.eventNames?.[0] ?? (ctx.eventIds?.[0] ? `Event ${formatHexId(ctx.eventIds[0])}` : '');
        title = `${kindLabel} #${ctx.parentContainerId}`;
        subtitle = [evLabel, ctx.bankId ? formatBankLabel(ctx.bankId, ctx.bankName) : '']
          .filter(Boolean)
          .join(' • ');
        sortWeight = 0;
      }
    } else if (groupBy === 'event') {
      const firstEvId = ctx?.eventIds?.[0];
      if (firstEvId) {
        key = `ev:${firstEvId}`;
        title = ctx?.eventNames?.[0] ?? `Event ${formatHexId(firstEvId)}`;
        const bankSuffix = ctx?.bankId ? ` • ${formatBankLabel(ctx.bankId, ctx.bankName)}` : '';
        subtitle = `Event ID ${firstEvId}${bankSuffix}`;
        sortWeight = 0;
      }
    }

    let grp = groups.get(key);
    if (!grp) {
      grp = { title, subtitle, entries: [], sortWeight };
      groups.set(key, grp);
    }
    grp.entries.push(entry);
  }

  const ordered = Array.from(groups.entries()).sort((a, b) => {
    if (a[1].sortWeight !== b[1].sortWeight) return a[1].sortWeight - b[1].sortWeight;
    return b[1].entries.length - a[1].entries.length || a[1].title.localeCompare(b[1].title);
  });

  const rows: VirtualTrackRow[] = [];
  for (const [groupKey, grp] of ordered) {
    const collapsed = collapsedGroups.has(groupKey);
    rows.push({
      kind: 'header',
      groupKey,
      title: grp.title,
      subtitle: grp.subtitle,
      count: grp.entries.length,
      trackUids: grp.entries.map((e) => e.uid),
      collapsed,
    });
    if (!collapsed) {
      for (const entry of grp.entries) rows.push({ kind: 'track', entry });
    }
  }
  return rows;
}

