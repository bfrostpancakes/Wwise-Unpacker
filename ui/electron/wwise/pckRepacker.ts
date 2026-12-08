import fs from 'node:fs';
import { parsePckFile, PckFileEntry } from './pckContainer';
import { repackBnkBuffer } from './bnkContainer';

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


export function repackPckFile(opts: PckRepackOptions): PckRepackResult {
  const parsed = parsePckFile(opts.sourcePath);
  const le = parsed.endian === 'little';
  const extReplacements = opts.extWemReplacementsByIndex ?? new Map<number, Buffer>();
  const bankReplacements =
    opts.embeddedBankWemReplacements ?? new Map<number, Map<number, Buffer>>();

  const rebuiltBanks = new Map<number, Buffer>();
  let replacedCount = 0;

  const srcFd = fs.openSync(opts.sourcePath, 'r');
  let srcClosed = false;
  try {
    for (const [bankIndex, mediaMap] of bankReplacements.entries()) {
      const bank = parsed.banks[bankIndex];
      if (!bank || mediaMap.size === 0) continue;
      const origBnk = Buffer.alloc(bank.size);
      fs.readSync(srcFd, origBnk, 0, bank.size, bank.byteOffset);
      const rebuilt = repackBnkBuffer(origBnk, mediaMap);
      rebuiltBanks.set(bankIndex, rebuilt.buffer);
      replacedCount += rebuilt.replacedCount;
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
      const rep = opts.wemReplacementsByIndex.get(w.index) ?? null;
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

    return { replacedCount, totalSize: writtenPos };
  } finally {
    if (!srcClosed) fs.closeSync(srcFd);
  }
}
