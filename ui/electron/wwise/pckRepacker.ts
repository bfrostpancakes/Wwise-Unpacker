import fs from 'node:fs';
import { parsePckFile, PckBankEntry, PckFileEntry, PckWemEntry } from './pckContainer';
import { patchBnkHircBuffer, repackBnkBuffer } from './bnkContainer';
import { BankMediaPatchEntry } from './hircParser';
import {
  classifyWwisePluginId,
  computeWemPrefetchLength,
  resolveWemPluginId,
} from './wemInspector';

export interface PckRepackOptions {
  sourcePath: string;
  outputPath: string;
  wemReplacementsByIndex: Map<number, Buffer>;
  extWemReplacementsByIndex?: Map<number, Buffer>;
  embeddedBankWemReplacements?: Map<number, Map<number, Buffer>>;
  onProgress?: (completed: number, total: number, label: string) => void;
}

export interface PckRepackResult {
  replacedCount: number;
  totalSize: number;
  hircPatchedObjects: number;
  prefetchSyncedCount: number;
  modifiedBankIds: number[];
  warnings: string[];
}

function writeU32(buf: Buffer, value: number, offset: number, le: boolean): void {
  if (le) buf.writeUInt32LE(value >>> 0, offset);
  else buf.writeUInt32BE(value >>> 0, offset);
}

function alignUp(value: number, alignment: number): number {
  const align = Math.max(1, alignment);
  const rem = value % align;
  return rem === 0 ? value : value + (align - rem);
}

function copyRange(srcFd: number, dstFd: number, srcOffset: number, size: number): void {
  const chunkSize = 4 * 1024 * 1024;
  const buf = Buffer.allocUnsafe(Math.min(chunkSize, Math.max(1, size)));
  let remaining = size;
  let pos = srcOffset;
  while (remaining > 0) {
    const toRead = Math.min(buf.length, remaining);
    const read = fs.readSync(srcFd, buf, 0, toRead, pos);
    if (read <= 0) break;
    fs.writeSync(dstFd, buf, 0, read);
    pos += read;
    remaining -= read;
  }
}

function writeZeros(dstFd: number, count: number): void {
  if (count <= 0) return;
  const zeroBuf = Buffer.alloc(Math.min(65536, count));
  let remaining = count;
  while (remaining > 0) {
    const n = Math.min(zeroBuf.length, remaining);
    fs.writeSync(dstFd, zeroBuf, 0, n);
    remaining -= n;
  }
}

interface PlannedItem {
  entry: PckFileEntry;
  newSize: number;
  newByteOffset: number;
  newOffsetBlocks: number;
  replacementBuf: Buffer | null;
  table: 'bank' | 'wem' | 'ext';
}

function bankReferencesAny(
  bank: PckBankEntry,
  sourceIds: Set<number>,
  bankIds: Set<number>
): boolean {
  const g = bank.hircGraph;
  if (!g) return false;
  for (const snd of g.sounds) {
    for (const sid of snd.sourceIds) {
      if (sourceIds.has(sid)) return true;
    }
    if (snd.sourceRefs) {
      for (const ref of snd.sourceRefs) {
        if (sourceIds.has(ref.sourceId) || bankIds.has(ref.fileId)) return true;
      }
    }
  }
  return false;
}

function isPrefetchPair(
  bank: PckBankEntry,
  mediaId: number,
  mediaSize: number,
  pckWem: PckWemEntry
): boolean {
  if (mediaSize < pckWem.size) return true;
  const g = bank.hircGraph;
  if (!g) return false;
  const expectedPrefetchSt = bank.bankVersion > 0 && bank.bankVersion <= 89 ? 2 : 1;
  for (const snd of g.sounds) {
    if (!snd.sourceRefs) continue;
    for (const ref of snd.sourceRefs) {
      if (ref.sourceId === mediaId && ref.streamType === expectedPrefetchSt) return true;
    }
  }
  return false;
}

function syncPrefetchStreamingPairs(
  parsed: ReturnType<typeof parsePckFile>,
  wemReplacements: Map<number, Buffer>,
  bankReplacements: Map<number, Map<number, Buffer>>
): number {
  const pckWemByIdLang = new Map<string, PckWemEntry>();
  const pckWemsById = new Map<number, PckWemEntry[]>();
  for (const w of parsed.wems) {
    pckWemByIdLang.set(`${w.id}:${w.langId}`, w);
    const list = pckWemsById.get(w.id) ?? [];
    list.push(w);
    pckWemsById.set(w.id, list);
  }

  let synced = 0;
  for (const bank of parsed.banks) {
    for (const media of bank.mediaEntries) {
      const byLang = pckWemByIdLang.get(`${media.id}:${bank.langId}`);
      const sameIdList = pckWemsById.get(media.id);
      const pckWem = byLang ?? (sameIdList && sameIdList.length === 1 ? sameIdList[0] : undefined);
      if (!pckWem || !isPrefetchPair(bank, media.id, media.size, pckWem)) continue;

      const wemRep = wemReplacements.get(pckWem.index);
      const bnkRep = bankReplacements.get(bank.index)?.get(media.id);
      if (!wemRep && !bnkRep) continue;

      const fullWem = wemRep ?? bnkRep!;
      wemReplacements.set(pckWem.index, fullWem);

      const prefetchLen = computeWemPrefetchLength(fullWem, media.size);
      const prefetchSlice = Buffer.from(fullWem.subarray(0, prefetchLen));
      const bMap = bankReplacements.get(bank.index) ?? new Map<number, Buffer>();
      bMap.set(media.id, prefetchSlice);
      bankReplacements.set(bank.index, bMap);
      synced++;
    }
  }
  return synced;
}

function collectReplacedPlugins(
  parsed: ReturnType<typeof parsePckFile>,
  wemReplacements: Map<number, Buffer>,
  extReplacements: Map<number, Buffer>,
  bankReplacements: Map<number, Map<number, Buffer>>
): {
  replacedPluginBySourceId: Map<number, number>;
  codecChangedStreamWems: Array<{ id: number; origCodec: string; newCodec: string }>;
} {
  const replacedPluginBySourceId = new Map<number, number>();
  const codecChangedStreamWems: Array<{ id: number; origCodec: string; newCodec: string }> = [];

  for (const [wIdx, buf] of wemReplacements.entries()) {
    const w = parsed.wems[wIdx];
    if (!w) continue;
    const plug = resolveWemPluginId(buf);
    if (plug !== null) {
      replacedPluginBySourceId.set(w.id, plug);
      const newCodec = classifyWwisePluginId(plug);
      if (w.wemInfo.codec !== 'unknown' && newCodec !== 'unknown' && newCodec !== w.wemInfo.codec) {
        codecChangedStreamWems.push({ id: w.id, origCodec: w.wemInfo.codec, newCodec });
      }
    }
  }
  for (const [eIdx, buf] of extReplacements.entries()) {
    const ew = parsed.externalWems[eIdx];
    if (!ew) continue;
    const plug = resolveWemPluginId(buf);
    if (plug !== null) replacedPluginBySourceId.set(ew.id, plug);
  }
  for (const mediaMap of bankReplacements.values()) {
    for (const [mediaId, buf] of mediaMap.entries()) {
      const plug = resolveWemPluginId(buf);
      if (plug !== null && !replacedPluginBySourceId.has(mediaId)) {
        replacedPluginBySourceId.set(mediaId, plug);
      }
    }
  }

  return { replacedPluginBySourceId, codecChangedStreamWems };
}


export function repackPckFile(opts: PckRepackOptions): PckRepackResult {
  const parsed = parsePckFile(opts.sourcePath);
  const le = parsed.endian === 'little';
  const warnings: string[] = [];

  const wemReplacements = new Map<number, Buffer>(opts.wemReplacementsByIndex);
  const extReplacements = new Map<number, Buffer>(opts.extWemReplacementsByIndex ?? []);
  const bankReplacements = new Map<number, Map<number, Buffer>>();
  for (const [bIdx, mMap] of (opts.embeddedBankWemReplacements ?? new Map()).entries()) {
    if (mMap.size > 0) bankReplacements.set(bIdx, new Map(mMap));
  }

  const prefetchSyncedCount = syncPrefetchStreamingPairs(parsed, wemReplacements, bankReplacements);
  const { replacedPluginBySourceId, codecChangedStreamWems } = collectReplacedPlugins(
    parsed,
    wemReplacements,
    extReplacements,
    bankReplacements
  );

  const rebuiltBanks = new Map<number, Buffer>();
  const bankMediaLayouts = new Map<number, Map<number, BankMediaPatchEntry>>();
  const modifiedBankIds = new Set<number>();
  let replacedCount = 0;
  let hircPatchedObjects = 0;

  const srcFd = fs.openSync(opts.sourcePath, 'r');
  let srcClosed = false;
  try {
    // Pass 1: Rebuild all embedded SoundBanks whose DIDX/DATA media changed
    for (const [bankIndex, mediaMap] of bankReplacements.entries()) {
      const bank = parsed.banks[bankIndex];
      if (!bank || mediaMap.size === 0) continue;
      const origBnk = Buffer.alloc(bank.size);
      fs.readSync(srcFd, origBnk, 0, bank.size, bank.byteOffset);
      const rebuilt = repackBnkBuffer(origBnk, mediaMap, { replacedPluginBySourceId });
      rebuiltBanks.set(bankIndex, rebuilt.buffer);
      const effectiveBankId = rebuilt.bankId || bank.id;
      if (effectiveBankId !== 0) {
        bankMediaLayouts.set(effectiveBankId, rebuilt.mediaLayout);
        modifiedBankIds.add(effectiveBankId);
      }
      replacedCount += rebuilt.replacedCount;
      hircPatchedObjects += rebuilt.hircPatchedObjects;
    }

    // Pass 2: Synchronize HIRC across ALL embedded SoundBanks in this .pck (event-only banks
    // referencing streamed .pck WEMs or cross-referencing modified media banks).
    const replacedSourceIds = new Set<number>(replacedPluginBySourceId.keys());
    const hircReferencedSourceIds = new Set<number>();

    if (bankMediaLayouts.size > 0 || replacedPluginBySourceId.size > 0) {
      for (const bank of parsed.banks) {
        if (bank.size < 16) continue;
        if (bank.hircGraph) {
          for (const snd of bank.hircGraph.sounds) {
            for (const sid of snd.sourceIds) hircReferencedSourceIds.add(sid);
          }
        }
        if (!bankReferencesAny(bank, replacedSourceIds, modifiedBankIds)) continue;

        let bnkBuf = rebuiltBanks.get(bank.index);
        if (!bnkBuf) {
          bnkBuf = Buffer.alloc(bank.size);
          fs.readSync(srcFd, bnkBuf, 0, bank.size, bank.byteOffset);
        }
        const patched = patchBnkHircBuffer(bnkBuf, {
          bankMediaLayouts,
          replacedPluginBySourceId,
        });
        if (patched.patchedObjects > 0) {
          rebuiltBanks.set(bank.index, patched.buffer);
          hircPatchedObjects += patched.patchedObjects;
        }
      }
    }

    const unlinkedCodecChanges = codecChangedStreamWems.filter(
      (item) => !hircReferencedSourceIds.has(item.id)
    );
    if (unlinkedCodecChanges.length > 0) {
      const sampleIds = unlinkedCodecChanges
        .slice(0, 4)
        .map((x) => x.id)
        .join(', ');
      warnings.push(
        `${unlinkedCodecChanges.length} streamed .WEM track(s) (${sampleIds}${
          unlinkedCodecChanges.length > 4 ? ', ...' : ''
        }) changed codec (${unlinkedCodecChanges[0].origCodec.toUpperCase()} -> ${unlinkedCodecChanges[0].newCodec.toUpperCase()}), ` +
          'but their HIRC SoundBank is not inside this .pck. Either encode with matching codec via Wwise CLI or also update the .pck containing their HIRC bank.'
      );
    }

    const bnkTableSize = 4 + parsed.banks.length * 20;
    const wemTableSize = 4 + parsed.wems.length * 20;
    const extTableSize = parsed.hasExternalTable ? 4 + parsed.externalWems.length * 24 : 0;
    const fixedMetaSize = parsed.hasExternalTable ? 20 : 16;
    const headerSize =
      fixedMetaSize + parsed.langMapRaw.length + bnkTableSize + wemTableSize + extTableSize;
    const headerTotalBytes = 8 + headerSize;

    let currentOffset = headerTotalBytes;
    const planList: PlannedItem[] = [];
    const schedule = (
      entry: PckFileEntry,
      replacementBuf: Buffer | null,
      table: 'bank' | 'wem' | 'ext'
    ) => {
      const align = Math.max(1, entry.blockSize);
      const alignedOffset = alignUp(currentOffset, align);
      const newSize = replacementBuf ? replacementBuf.length : entry.size;
      planList.push({
        entry,
        newSize,
        newByteOffset: alignedOffset,
        newOffsetBlocks: Math.floor(alignedOffset / align),
        replacementBuf,
        table,
      });
      currentOffset = alignedOffset + newSize;
    };

    for (const b of parsed.banks) schedule(b, rebuiltBanks.get(b.index) ?? null, 'bank');
    for (const w of parsed.wems) {
      const rep = wemReplacements.get(w.index) ?? null;
      if (rep) replacedCount++;
      schedule(w, rep, 'wem');
    }
    for (const ew of parsed.externalWems) {
      const rep = extReplacements.get(ew.index) ?? null;
      if (rep) replacedCount++;
      schedule(ew, rep, 'ext');
    }

    const headerBuf = Buffer.alloc(headerTotalBytes);
    headerBuf.write('AKPK', 0, 4, 'ascii');
    writeU32(headerBuf, headerSize, 4, le);
    writeU32(headerBuf, 1, 8, le);
    writeU32(headerBuf, parsed.langMapRaw.length, 12, le);
    writeU32(headerBuf, bnkTableSize, 16, le);
    writeU32(headerBuf, wemTableSize, 20, le);

    let cursor = 24;
    if (parsed.hasExternalTable) {
      writeU32(headerBuf, extTableSize, cursor, le);
      cursor += 4;
    }

    parsed.langMapRaw.copy(headerBuf, cursor);
    cursor += parsed.langMapRaw.length;

    const writeTable32 = (items: PlannedItem[]) => {
      writeU32(headerBuf, items.length, cursor, le);
      cursor += 4;
      for (const item of items) {
        writeU32(headerBuf, item.entry.id, cursor, le);
        writeU32(headerBuf, item.entry.blockSize, cursor + 4, le);
        writeU32(headerBuf, item.newSize, cursor + 8, le);
        writeU32(headerBuf, item.newOffsetBlocks, cursor + 12, le);
        writeU32(headerBuf, item.entry.langId, cursor + 16, le);
        cursor += 20;
      }
    };

    writeTable32(planList.filter((p) => p.table === 'bank'));
    writeTable32(planList.filter((p) => p.table === 'wem'));

    if (parsed.hasExternalTable) {
      const extItems = planList.filter((p) => p.table === 'ext');
      writeU32(headerBuf, extItems.length, cursor, le);
      cursor += 4;
      for (const item of extItems) {
        writeU32(headerBuf, item.entry.id, cursor, le);
        writeU32(headerBuf, item.entry.idHigh ?? 0, cursor + 4, le);
        writeU32(headerBuf, item.entry.blockSize, cursor + 8, le);
        writeU32(headerBuf, item.newSize, cursor + 12, le);
        writeU32(headerBuf, item.newOffsetBlocks, cursor + 16, le);
        writeU32(headerBuf, item.entry.langId, cursor + 20, le);
        cursor += 24;
      }
    }

    const sameFile = opts.outputPath.toLowerCase() === opts.sourcePath.toLowerCase();
    const targetWritePath = sameFile ? `${opts.outputPath}.tmp_repack` : opts.outputPath;
    const dstFd = fs.openSync(targetWritePath, 'w');
    let writtenPos = 0;

    try {
      fs.writeSync(dstFd, headerBuf);
      writtenPos += headerBuf.length;

      for (let i = 0; i < planList.length; i++) {
        const item = planList[i];
        if (item.newByteOffset > writtenPos) {
          writeZeros(dstFd, item.newByteOffset - writtenPos);
          writtenPos = item.newByteOffset;
        }
        if (item.replacementBuf) {
          fs.writeSync(dstFd, item.replacementBuf);
          writtenPos += item.replacementBuf.length;
        } else {
          copyRange(srcFd, dstFd, item.entry.byteOffset, item.entry.size);
          writtenPos += item.entry.size;
        }
        if (opts.onProgress && (i % 25 === 0 || i === planList.length - 1)) {
          opts.onProgress(i + 1, planList.length, `${item.entry.id}.wem`);
        }
      }
    } finally {
      fs.closeSync(dstFd);
    }

    if (sameFile) {
      fs.closeSync(srcFd);
      srcClosed = true;
      fs.renameSync(targetWritePath, opts.outputPath);
    }

    return {
      replacedCount,
      totalSize: writtenPos,
      hircPatchedObjects,
      prefetchSyncedCount,
      modifiedBankIds: Array.from(modifiedBankIds),
      warnings,
    };
  } finally {
    if (!srcClosed) fs.closeSync(srcFd);
  }
}
