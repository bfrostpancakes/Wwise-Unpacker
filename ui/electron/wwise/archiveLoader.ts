import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ArchiveHircStats, AudioEntry, LoadedArchive } from '../../shared/types';
import { ResolvedTools } from './toolPaths';
import { inspectWemBuffer } from './wemInspector';
import { parseBnkBuffer } from './bnkContainer';
import { parsePckFile } from './pckContainer';
import { scanArchiveWithQuickBms } from './wavescanFallback';
import { BankHircGraph } from './hircParser';
import { getAnalysisCachePath, loadAnalysisCache } from './audioProfiler';

export interface InternalEntrySource {
  kind: 'pck-wem' | 'pck-ext-wem' | 'pck-bnk-wem' | 'bnk-wem' | 'standalone-wem' | 'raw-file';
  pckIndex?: number;
  bankIndex?: number;
  bankId?: number;
  mediaId: number;
  byteOffset: number;
  size: number;
  rawFilePath?: string;
}

export interface LoadedArchiveState {
  archive: LoadedArchive;
  sources: Map<string, InternalEntrySource>;
  hircGraphs: BankHircGraph[];
  stidNames: Map<number, string>;
  bankEmbeddedCounts: Map<number, number>;
  bankVersions: Map<number, number>;
}

function summarizeHircGraphs(graphs: BankHircGraph[]): ArchiveHircStats | undefined {
  if (graphs.length === 0) return undefined;
  let eventsCount = 0;
  let containersCount = 0;
  let soundsCount = 0;
  for (const g of graphs) {
    eventsCount += g.events.length;
    containersCount += g.containers.length;
    soundsCount += g.sounds.length;
  }
  return { banksParsed: graphs.length, eventsCount, containersCount, soundsCount };
}

export function toHexId(id: number): string {
  return `0x${(id >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

export function extractIdFromFileName(fileName: string): number | null {
  const base = path.basename(fileName, path.extname(fileName));
  if (base.toLowerCase().startsWith('0x')) {
    const hexMatch = base.match(/^0x([0-9a-fA-F]{1,8})(?:[_\s~-]|$)/i);
    if (hexMatch) return parseInt(hexMatch[1], 16) >>> 0;
  }
  const decMatch = base.match(/^(\d{1,10})(?:[_\s~-]|$)/);
  if (decMatch) {
    const val = Number(decMatch[1]);
    if (Number.isSafeInteger(val) && val >= 0 && val <= 0xffffffff) return val >>> 0;
  }
  return null;
}

function makeEntry(
  base: Omit<AudioEntry, 'idHex' | 'replacementPath' | 'replacementName' | 'replacementSize'>
): AudioEntry {
  return {
    ...base,
    idHex: toHexId(base.id),
    replacementPath: null,
    replacementName: null,
    replacementSize: null,
  };
}

async function loadWithQuickBmsFallback(
  filePath: string,
  archiveId: string,
  archiveName: string,
  fileSize: number,
  tools: ResolvedTools,
  tempRoot: string
): Promise<LoadedArchiveState> {
  const scanDir = path.join(tempRoot, 'scan', archiveId);
  const scanned = await scanArchiveWithQuickBms(filePath, scanDir, tools);
  const sources = new Map<string, InternalEntrySource>();
  const entries: AudioEntry[] = scanned.map((s) => {
    const uid = `${archiveId}::raw::${s.index + 1}`;
    sources.set(uid, {
      kind: 'raw-file',
      mediaId: s.index + 1,
      byteOffset: 0,
      size: s.size,
      rawFilePath: s.filePath,
    });
    return makeEntry({
      uid,
      archiveId,
      archivePath: filePath,
      archiveName,
      containerType: 'raw',
      kind: 'raw-wav',
      id: s.index + 1,
      language: 'Scanned',
      cueName: s.wemInfo.cueName || path.basename(s.fileName, '.wav'),
      codec: s.wemInfo.codec,
      formatTag: s.wemInfo.formatTag,
      channels: s.wemInfo.channels,
      sampleRate: s.wemInfo.sampleRate,
      durationSec: s.wemInfo.durationSec,
      size: s.size,
      offset: 0,
    });
  });

  return {
    archive: {
      id: archiveId,
      path: filePath,
      name: archiveName,
      type: 'raw',
      size: fileSize,
      endian: 'little',
      languages: ['Scanned'],
      embeddedBanksCount: 0,
      entries,
      warnings: [
        'Parsed via QuickBMS wavescan fallback (read-only unpack; repacking requires AKPK .pck or BKHD .bnk).',
      ],
      canRepack: false,
    },
    sources,
    hircGraphs: [],
    stidNames: new Map(),
    bankEmbeddedCounts: new Map(),
    bankVersions: new Map(),
  };
}

function loadStandaloneWem(
  filePath: string,
  archiveId: string,
  archiveName: string,
  fileSize: number
): LoadedArchiveState {
  const buf = fs.readFileSync(filePath);
  const info = inspectWemBuffer(buf, fileSize);
  const id = extractIdFromFileName(archiveName) ?? 1;
  const uid = `${archiveId}::wem::${id}::0`;
  const sources = new Map<string, InternalEntrySource>([
    [uid, { kind: 'standalone-wem', mediaId: id, byteOffset: 0, size: fileSize }],
  ]);
  return {
    archive: {
      id: archiveId,
      path: filePath,
      name: archiveName,
      type: 'wem',
      size: fileSize,
      endian: info.endian,
      languages: ['Standalone'],
      embeddedBanksCount: 0,
      entries: [
        makeEntry({
          uid,
          archiveId,
          archivePath: filePath,
          archiveName,
          containerType: 'wem',
          kind: 'wem',
          id,
          language: 'Standalone',
          cueName: info.cueName || path.basename(archiveName, path.extname(archiveName)),
          codec: info.codec,
          formatTag: info.formatTag,
          channels: info.channels,
          sampleRate: info.sampleRate,
          durationSec: info.durationSec,
          size: fileSize,
          offset: 0,
        }),
      ],
      warnings: [],
      canRepack: false,
    },
    sources,
    hircGraphs: [],
    stidNames: new Map(),
    bankEmbeddedCounts: new Map(),
    bankVersions: new Map(),
  };
}

function loadBnk(
  filePath: string,
  archiveId: string,
  archiveName: string,
  fileSize: number
): LoadedArchiveState {
  const parsed = parseBnkBuffer(fs.readFileSync(filePath));
  const sources = new Map<string, InternalEntrySource>();
  const entries: AudioEntry[] = [];
  parsed.entries.forEach((m, idx) => {
    const uid = `${archiveId}::bnk::${m.id}::${idx}`;
    sources.set(uid, {
      kind: 'bnk-wem',
      bankId: parsed.bankId || undefined,
      mediaId: m.id,
      byteOffset: m.dataAbsoluteOffset,
      size: m.size,
    });
    entries.push(
      makeEntry({
        uid,
        archiveId,
        archivePath: filePath,
        archiveName,
        containerType: 'bnk',
        kind: 'wem',
        parentBankId: parsed.bankId || undefined,
        id: m.id,
        language: 'SoundBank',
        cueName: m.wemInfo.cueName,
        codec: m.wemInfo.codec,
        formatTag: m.wemInfo.formatTag,
        channels: m.wemInfo.channels,
        sampleRate: m.wemInfo.sampleRate,
        durationSec: m.wemInfo.durationSec,
        size: m.size,
        offset: m.dataAbsoluteOffset,
      })
    );
  });

  const hircGraphs = parsed.hircGraph ? [parsed.hircGraph] : [];
  const stidNames = new Map(parsed.stidNames);
  const bankEmbeddedCounts = new Map<number, number>();
  const bankVersions = new Map<number, number>();
  if (parsed.bankId) {
    bankEmbeddedCounts.set(parsed.bankId, parsed.entries.length);
    if (parsed.bankVersion) bankVersions.set(parsed.bankId, parsed.bankVersion);
  }
  const hircStats = summarizeHircGraphs(hircGraphs);

  const warnings =
    entries.length === 0
      ? [
          hircStats
            ? `Event/Hierarchy SoundBank (0 embedded DIDX tracks; parsed ${hircStats.eventsCount} events, ${hircStats.containersCount} containers, ${hircStats.soundsCount} sounds — cross-linked to loaded containers).`
            : 'SoundBank contains no embedded DIDX/DATA audio (event-only HIRC bank).',
        ]
      : [];
  return {
    archive: {
      id: archiveId,
      path: filePath,
      name: archiveName,
      type: 'bnk',
      size: fileSize,
      endian: parsed.endian,
      languages: ['SoundBank'],
      embeddedBanksCount: 0,
      entries,
      warnings,
      canRepack: entries.length > 0,
      hircStats,
    },
    sources,
    hircGraphs,
    stidNames,
    bankEmbeddedCounts,
    bankVersions,
  };
}

function loadPck(
  filePath: string,
  archiveId: string,
  archiveName: string,
  fileSize: number
): LoadedArchiveState {
  const parsed = parsePckFile(filePath);
  const sources = new Map<string, InternalEntrySource>();
  const entries: AudioEntry[] = [];
  const langSet = new Set<string>();

  const pushWem = (w: typeof parsed.wems[number], isExt: boolean) => {
    langSet.add(w.language);
    const uid = `${archiveId}::${isExt ? 'pck-ext' : 'pck-wem'}::${w.id}::${w.index}`;
    sources.set(uid, {
      kind: isExt ? 'pck-ext-wem' : 'pck-wem',
      pckIndex: w.index,
      mediaId: w.id,
      byteOffset: w.byteOffset,
      size: w.size,
    });
    entries.push(
      makeEntry({
        uid,
        archiveId,
        archivePath: filePath,
        archiveName,
        containerType: 'pck',
        kind: 'wem',
        id: w.id,
        language: w.language,
        cueName: w.wemInfo.cueName,
        codec: w.wemInfo.codec,
        formatTag: w.wemInfo.formatTag,
        channels: w.wemInfo.channels,
        sampleRate: w.wemInfo.sampleRate,
        durationSec: w.wemInfo.durationSec,
        size: w.size,
        offset: w.byteOffset,
      })
    );
  };

  for (const w of parsed.wems) pushWem(w, false);
  for (const ew of parsed.externalWems) pushWem(ew, true);

  const hircGraphs: BankHircGraph[] = [];
  const stidNames = new Map<number, string>();
  const bankEmbeddedCounts = new Map<number, number>();
  const bankVersions = new Map<number, number>();

  for (const bank of parsed.banks) {
    langSet.add(bank.language);
    bankEmbeddedCounts.set(bank.id, bank.mediaEntries.length);
    if (bank.bankVersion) bankVersions.set(bank.id, bank.bankVersion);
    for (const [k, v] of bank.stidNames.entries()) stidNames.set(k, v);
    if (bank.hircGraph) hircGraphs.push(bank.hircGraph);

    bank.mediaEntries.forEach((m, mIdx) => {
      const uid = `${archiveId}::pck-bnk::${bank.index}::${m.id}::${mIdx}`;
      const absOffset = bank.byteOffset + m.dataAbsoluteOffset;
      sources.set(uid, {
        kind: 'pck-bnk-wem',
        bankIndex: bank.index,
        bankId: bank.id,
        mediaId: m.id,
        byteOffset: absOffset,
        size: m.size,
      });
      entries.push(
        makeEntry({
          uid,
          archiveId,
          archivePath: filePath,
          archiveName,
          containerType: 'pck',
          kind: 'embedded-bnk-wem',
          parentBankId: bank.id,
          parentBankIndex: bank.index,
          id: m.id,
          language: bank.language,
          cueName: m.wemInfo.cueName,
          codec: m.wemInfo.codec,
          formatTag: m.wemInfo.formatTag,
          channels: m.wemInfo.channels,
          sampleRate: m.wemInfo.sampleRate,
          durationSec: m.wemInfo.durationSec,
          size: m.size,
          offset: absOffset,
        })
      );
    });
  }

  return {
    archive: {
      id: archiveId,
      path: filePath,
      name: archiveName,
      type: 'pck',
      size: fileSize,
      endian: parsed.endian,
      languages: Array.from(langSet),
      embeddedBanksCount: parsed.banks.length,
      entries,
      warnings: [],
      canRepack: true,
      hircStats: summarizeHircGraphs(hircGraphs),
    },
    sources,
    hircGraphs,
    stidNames,
    bankEmbeddedCounts,
    bankVersions,
  };
}

export async function loadContainerFile(
  filePath: string,
  tools: ResolvedTools,
  tempRoot: string
): Promise<LoadedArchiveState> {
  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const archiveName = path.basename(filePath);
  const archiveId = crypto.createHash('sha1').update(filePath.toLowerCase()).digest('hex').slice(0, 12);

  let state: LoadedArchiveState;
  if (ext === '.wem') {
    state = loadStandaloneWem(filePath, archiveId, archiveName, stat.size);
  } else if (ext === '.bnk') {
    try {
      state = loadBnk(filePath, archiveId, archiveName, stat.size);
    } catch {
      state = await loadWithQuickBmsFallback(filePath, archiveId, archiveName, stat.size, tools, tempRoot);
    }
  } else {
    try {
      state = loadPck(filePath, archiveId, archiveName, stat.size);
    } catch {
      state = await loadWithQuickBmsFallback(filePath, archiveId, archiveName, stat.size, tools, tempRoot);
    }
  }

  // Hydrate previously computed acoustic profiles from persistent temp cache (instant, zero decode)
  const cachePath = getAnalysisCachePath(tempRoot, archiveId, stat.size, stat.mtimeMs);
  const cachedProfiles = loadAnalysisCache(cachePath);
  if (Object.keys(cachedProfiles).length > 0) {
    for (const entry of state.archive.entries) {
      const prof = cachedProfiles[entry.uid];
      if (prof) entry.acousticProfile = prof;
    }
  }

  return state;
}
