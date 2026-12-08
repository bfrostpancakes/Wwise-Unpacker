import fs from 'node:fs';
import { inspectWemBuffer, WemHeaderInfo } from './wemInspector';
import { parseBnkFromFd, BnkMediaEntry } from './bnkContainer';
import { BankHircGraph } from './hircParser';

export interface PckFileEntry {
  index: number;
  id: number;
  idHigh?: number;
  blockSize: number;
  size: number;
  offsetBlocks: number;
  byteOffset: number;
  langId: number;
  language: string;
}

export interface PckWemEntry extends PckFileEntry {
  wemInfo: WemHeaderInfo;
}

export interface PckBankEntry extends PckFileEntry {
  bankVersion: number;
  mediaEntries: BnkMediaEntry[];
  stidNames: Map<number, string>;
  hircGraph: BankHircGraph | null;
}

export interface ParsedPck {
  endian: 'little' | 'big';
  headerSize: number;
  langMapRaw: Buffer;
  languages: Map<number, string>;
  banks: PckBankEntry[];
  wems: PckWemEntry[];
  externalWems: PckWemEntry[];
  hasExternalTable: boolean;
}

function readU32(buf: Buffer, offset: number, le: boolean): number {
  return le ? buf.readUInt32LE(offset) : buf.readUInt32BE(offset);
}

function writeU32(buf: Buffer, value: number, offset: number, le: boolean): void {
  if (le) buf.writeUInt32LE(value >>> 0, offset);
  else buf.writeUInt32BE(value >>> 0, offset);
}

function parseLanguageMap(langBuf: Buffer, le: boolean): Map<number, string> {
  const map = new Map<number, string>();
  if (langBuf.length < 4) return map;
  const count = readU32(langBuf, 0, le);
  if (count === 0 || 4 + count * 8 > langBuf.length) return map;

  for (let i = 0; i < count; i++) {
    const strOffset = readU32(langBuf, 4 + i * 8, le);
    const langId = readU32(langBuf, 8 + i * 8, le);
    if (strOffset >= langBuf.length) continue;

    const isUtf16 =
      strOffset + 1 < langBuf.length &&
      (le ? langBuf[strOffset + 1] === 0 : langBuf[strOffset] === 0);

    let name = '';
    if (isUtf16) {
      let end = strOffset;
      while (end + 1 < langBuf.length) {
        const code = le ? langBuf.readUInt16LE(end) : langBuf.readUInt16BE(end);
        if (code === 0) break;
        name += String.fromCharCode(code);
        end += 2;
      }
    } else {
      let end = strOffset;
      while (end < langBuf.length && langBuf[end] !== 0) end++;
      name = langBuf.toString('utf8', strOffset, end);
    }
    map.set(langId, name || `Lang_${langId}`);
  }
  return map;
}

function readSliceFromFd(fd: number, offset: number, length: number): Buffer {
  if (length <= 0) return Buffer.alloc(0);
  const buf = Buffer.alloc(length);
  const bytesRead = fs.readSync(fd, buf, 0, length, offset);
  return bytesRead === length ? buf : buf.subarray(0, bytesRead);
}

export function extractRangeFromFile(filePath: string, offset: number, size: number): Buffer {
  const fd = fs.openSync(filePath, 'r');
  try {
    return readSliceFromFd(fd, offset, size);
  } finally {
    fs.closeSync(fd);
  }
}

export function parsePckFile(filePath: string): ParsedPck {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (stat.size < 28) {
      throw new Error('File too small to be a Wwise AKPK (.pck) archive.');
    }

    const prefix = readSliceFromFd(fd, 0, 28);
    if (prefix.toString('ascii', 0, 4) !== 'AKPK') {
      throw new Error('Not a valid Wwise AKPK (.pck) file.');
    }

    const le = prefix.readUInt32LE(8) === 1;
    const headerSize = readU32(prefix, 4, le);
    if (headerSize < 16 || 8 + headerSize > stat.size) {
      throw new Error(`Invalid AKPK headerSize (${headerSize}).`);
    }

    const headerBuf = readSliceFromFd(fd, 0, 8 + headerSize);
    const langMapSize = readU32(headerBuf, 12, le);
    const bnkTableSize = readU32(headerBuf, 16, le);
    const wemTableSize = readU32(headerBuf, 20, le);

    const remaining = headerSize - (16 + langMapSize + bnkTableSize + wemTableSize);
    const hasExternalTable = remaining >= 4;
    let cursor = 24;
    let extTableSize = 0;
    if (hasExternalTable) {
      extTableSize = readU32(headerBuf, cursor, le);
      cursor += 4;
    }

    const langMapRaw = Buffer.from(headerBuf.subarray(cursor, cursor + langMapSize));
    const languages = parseLanguageMap(langMapRaw, le);
    cursor += langMapSize;

    const bnkTableBuf = headerBuf.subarray(cursor, cursor + bnkTableSize);
    cursor += bnkTableSize;

    const wemTableBuf = headerBuf.subarray(cursor, cursor + wemTableSize);
    cursor += wemTableSize;

    const extTableBuf =
      hasExternalTable && extTableSize > 0
        ? headerBuf.subarray(cursor, Math.min(headerBuf.length, cursor + extTableSize))
        : Buffer.alloc(0);

    const parseTable32 = (tableBuf: Buffer): PckFileEntry[] => {
      if (tableBuf.length < 4) return [];
      const count = readU32(tableBuf, 0, le);
      const list: PckFileEntry[] = [];
      for (let i = 0; i < count; i++) {
        const base = 4 + i * 20;
        if (base + 20 > tableBuf.length) break;
        const id = readU32(tableBuf, base, le);
        const blockSize = Math.max(1, readU32(tableBuf, base + 4, le));
        const size = readU32(tableBuf, base + 8, le);
        const offsetBlocks = readU32(tableBuf, base + 12, le);
        const langId = readU32(tableBuf, base + 16, le);
        list.push({
          index: i,
          id,
          blockSize,
          size,
          offsetBlocks,
          byteOffset: offsetBlocks * blockSize,
          langId,
          language: languages.get(langId) ?? (langId === 0 ? 'SFX' : `Lang_${langId}`),
        });
      }
      return list;
    };

    const banks: PckBankEntry[] = parseTable32(bnkTableBuf).map((b) => {
      let bankVersion = 0;
      let mediaEntries: BnkMediaEntry[] = [];
      let stidNames = new Map<number, string>();
      let hircGraph: BankHircGraph | null = null;
      if (b.size >= 16 && b.byteOffset + b.size <= stat.size) {
        try {
          const parsedBnk = parseBnkFromFd(fd, b.byteOffset, b.size);
          bankVersion = parsedBnk.bankVersion;
          mediaEntries = parsedBnk.entries;
          stidNames = parsedBnk.stidNames;
          hircGraph = parsedBnk.hircGraph;
        } catch {
          mediaEntries = [];
        }
      }
      return { ...b, bankVersion, mediaEntries, stidNames, hircGraph };
    });

    const wems: PckWemEntry[] = parseTable32(wemTableBuf).map((w) => {
      const probeLen = Math.min(4096, w.size, Math.max(0, stat.size - w.byteOffset));
      const wemInfo =
        probeLen >= 16
          ? inspectWemBuffer(readSliceFromFd(fd, w.byteOffset, probeLen), w.size)
          : inspectWemBuffer(Buffer.alloc(0));
      return { ...w, wemInfo };
    });

    const externalWems: PckWemEntry[] = [];
    if (extTableBuf.length >= 4) {
      const extCount = readU32(extTableBuf, 0, le);
      for (let i = 0; i < extCount; i++) {
        const base = 4 + i * 24;
        if (base + 24 > extTableBuf.length) break;
        const id = readU32(extTableBuf, base, le);
        const idHigh = readU32(extTableBuf, base + 4, le);
        const blockSize = Math.max(1, readU32(extTableBuf, base + 8, le));
        const size = readU32(extTableBuf, base + 12, le);
        const offsetBlocks = readU32(extTableBuf, base + 16, le);
        const langId = readU32(extTableBuf, base + 20, le);
        const byteOffset = offsetBlocks * blockSize;
        const probeLen = Math.min(4096, size, Math.max(0, stat.size - byteOffset));
        const wemInfo =
          probeLen >= 16
            ? inspectWemBuffer(readSliceFromFd(fd, byteOffset, probeLen), size)
            : inspectWemBuffer(Buffer.alloc(0));
        externalWems.push({
          index: i,
          id,
          idHigh,
          blockSize,
          size,
          offsetBlocks,
          byteOffset,
          langId,
          language: languages.get(langId) ?? `Ext_${langId}`,
          wemInfo,
        });
      }
    }

    return {
      endian: le ? 'little' : 'big',
      headerSize,
      langMapRaw,
      languages,
      banks,
      wems,
      externalWems,
      hasExternalTable,
    };
  } finally {
    fs.closeSync(fd);
  }
}
