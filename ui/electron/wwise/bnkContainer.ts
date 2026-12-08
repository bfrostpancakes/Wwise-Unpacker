import fs from 'node:fs';
import { inspectWemBuffer, WemHeaderInfo } from './wemInspector';
import { BankHircGraph, parseHircChunk, parseStidChunk } from './hircParser';

export interface BnkChunk {
  tag: string;
  data: Buffer;
}

export interface BnkMediaEntry {
  id: number;
  offset: number; // offset inside DATA chunk
  size: number;
  dataAbsoluteOffset: number; // offset inside BNK buffer
  wemInfo: WemHeaderInfo;
}

export interface ParsedBnk {
  endian: 'little' | 'big';
  bankVersion: number;
  bankId: number;
  chunks: BnkChunk[];
  entries: BnkMediaEntry[];
  hasData: boolean;
  stidNames: Map<number, string>;
  hircGraph: BankHircGraph | null;
}

export type ParsedBnkMetadata = Omit<ParsedBnk, 'chunks'>;

function readU32(buf: Buffer, offset: number, le: boolean): number {
  return le ? buf.readUInt32LE(offset) : buf.readUInt32BE(offset);
}

function writeU32(buf: Buffer, value: number, offset: number, le: boolean): void {
  if (le) buf.writeUInt32LE(value >>> 0, offset);
  else buf.writeUInt32BE(value >>> 0, offset);
}

/**
 * Parses a Wwise .bnk SoundBank buffer into chunks (BKHD, DIDX, DATA, HIRC, etc.)
 * and extracts media entry metadata.
 */
export function parseBnkBuffer(buf: Buffer): ParsedBnk {
  if (buf.length < 16) {
    throw new Error('Buffer too small to be a valid Wwise .bnk SoundBank.');
  }

  const firstTag = buf.toString('ascii', 0, 4);
  if (firstTag !== 'BKHD') {
    throw new Error(`Invalid .bnk header: expected "BKHD", found "${firstTag}".`);
  }

  const leSize = buf.readUInt32LE(4);
  const beSize = buf.readUInt32BE(4);
  const le = leSize < beSize && leSize <= buf.length - 8;

  const chunks: BnkChunk[] = [];
  let pos = 0;
  let bankVersion = 0;
  let bankId = 0;
  let didxBuffer: Buffer | null = null;
  let dataChunkStart = -1;
  let dataBuffer: Buffer | null = null;
  let stidBuffer: Buffer | null = null;
  let hircBuffer: Buffer | null = null;

  while (pos + 8 <= buf.length) {
    const tag = buf.toString('ascii', pos, pos + 4);
    const size = readU32(buf, pos + 4, le);
    const bodyStart = pos + 8;
    const bodyEnd = bodyStart + size;

    if (bodyEnd > buf.length) {
      // Handle trailing padding or truncated last chunk safely
      const clamped = buf.subarray(bodyStart);
      chunks.push({ tag, data: clamped });
      break;
    }

    const slice = buf.subarray(bodyStart, bodyEnd);
    chunks.push({ tag, data: slice });

    if (tag === 'BKHD' && slice.length >= 8) {
      bankVersion = readU32(slice, 0, le);
      bankId = readU32(slice, 4, le);
    } else if (tag === 'DIDX') {
      didxBuffer = slice;
    } else if (tag === 'DATA') {
      dataChunkStart = bodyStart;
      dataBuffer = slice;
    } else if (tag === 'STID') {
      stidBuffer = slice;
    } else if (tag === 'HIRC') {
      hircBuffer = slice;
    }

    pos = bodyEnd;
  }

  const entries: BnkMediaEntry[] = [];
  if (didxBuffer && dataBuffer) {
    const count = Math.floor(didxBuffer.length / 12);
    for (let i = 0; i < count; i++) {
      const base = i * 12;
      const id = readU32(didxBuffer, base, le);
      const offset = readU32(didxBuffer, base + 4, le);
      const size = readU32(didxBuffer, base + 8, le);

      if (offset + size <= dataBuffer.length) {
        const headerSlice = dataBuffer.subarray(
          offset,
          Math.min(offset + size, offset + 4096)
        );
        const wemInfo = inspectWemBuffer(headerSlice, size);
        entries.push({
          id,
          offset,
          size,
          dataAbsoluteOffset: dataChunkStart + offset,
          wemInfo,
        });
      }
    }
  }

  const stidNames = stidBuffer ? parseStidChunk(stidBuffer, le) : new Map<number, string>();
  const hircGraph = hircBuffer ? parseHircChunk(hircBuffer, le, bankVersion, bankId) : null;

  return {
    endian: le ? 'little' : 'big',
    bankVersion,
    bankId,
    chunks,
    entries,
    hasData: dataBuffer !== null,
    stidNames,
    hircGraph,
  };
}

function readFdSlice(fd: number, offset: number, length: number): Buffer {
  if (length <= 0) return Buffer.alloc(0);
  const out = Buffer.alloc(length);
  const read = fs.readSync(fd, out, 0, length, offset);
  return read === length ? out : out.subarray(0, read);
}

/**
 * Parses an embedded .bnk directly from an open file descriptor without reading
 * the full `DATA` chunk payload—only reads `BKHD`, `DIDX`, `STID`, `HIRC`, and
 * 4 KB header probes per `DIDX` media entry.
 */
export function parseBnkFromFd(
  fd: number,
  bnkOffset: number,
  bnkSize: number
): ParsedBnkMetadata {
  if (bnkSize < 16) {
    throw new Error('Embedded .bnk too small to be a valid Wwise SoundBank.');
  }
  const head = readFdSlice(fd, bnkOffset, 16);
  if (head.length < 16 || head.toString('ascii', 0, 4) !== 'BKHD') {
    throw new Error('Embedded .bnk missing BKHD header.');
  }
  const leSize = head.readUInt32LE(4);
  const beSize = head.readUInt32BE(4);
  const le = leSize < beSize && leSize <= bnkSize - 8;

  const MAX_META_CHUNK = 64 * 1024 * 1024;
  let pos = 0;
  let bankVersion = 0;
  let bankId = 0;
  let didxBuffer: Buffer | null = null;
  let dataChunkStart = -1;
  let dataChunkSize = 0;
  let stidBuffer: Buffer | null = null;
  let hircBuffer: Buffer | null = null;

  const chunkHdr = Buffer.alloc(8);
  while (pos + 8 <= bnkSize) {
    const read = fs.readSync(fd, chunkHdr, 0, 8, bnkOffset + pos);
    if (read < 8) break;
    const tag = chunkHdr.toString('ascii', 0, 4);
    const size = readU32(chunkHdr, 4, le);
    const bodyStart = pos + 8;
    const bodyEnd = bodyStart + size;
    if (bodyEnd > bnkSize) break;

    if (tag === 'BKHD' && size >= 8 && size <= MAX_META_CHUNK) {
      const slice = readFdSlice(fd, bnkOffset + bodyStart, Math.min(size, 64));
      if (slice.length >= 8) {
        bankVersion = readU32(slice, 0, le);
        bankId = readU32(slice, 4, le);
      }
    } else if (tag === 'DIDX' && size <= MAX_META_CHUNK) {
      didxBuffer = readFdSlice(fd, bnkOffset + bodyStart, size);
    } else if (tag === 'DATA') {
      dataChunkStart = bodyStart;
      dataChunkSize = size;
    } else if (tag === 'STID' && size <= MAX_META_CHUNK) {
      stidBuffer = readFdSlice(fd, bnkOffset + bodyStart, size);
    } else if (tag === 'HIRC' && size <= MAX_META_CHUNK) {
      hircBuffer = readFdSlice(fd, bnkOffset + bodyStart, size);
    }

    pos = bodyEnd;
  }

  const entries: BnkMediaEntry[] = [];
  if (didxBuffer && dataChunkStart >= 0) {
    const count = Math.floor(didxBuffer.length / 12);
    for (let i = 0; i < count; i++) {
      const base = i * 12;
      const id = readU32(didxBuffer, base, le);
      const offset = readU32(didxBuffer, base + 4, le);
      const size = readU32(didxBuffer, base + 8, le);
      if (offset + size <= dataChunkSize) {
        const probeLen = Math.min(size, 4096);
        const headerSlice = readFdSlice(fd, bnkOffset + dataChunkStart + offset, probeLen);
        entries.push({
          id,
          offset,
          size,
          dataAbsoluteOffset: dataChunkStart + offset,
          wemInfo: inspectWemBuffer(headerSlice, size),
        });
      }
    }
  }

  return {
    endian: le ? 'little' : 'big',
    bankVersion,
    bankId,
    entries,
    hasData: dataChunkStart >= 0,
    stidNames: stidBuffer ? parseStidChunk(stidBuffer, le) : new Map<number, string>(),
    hircGraph: hircBuffer ? parseHircChunk(hircBuffer, le, bankVersion, bankId) : null,
  };
}

/**
 * Extracts raw WEM bytes for a specific entry from a BNK buffer.
 */
export function extractWemFromBnk(buf: Buffer, entry: BnkMediaEntry): Buffer {
  return Buffer.from(
    buf.subarray(entry.dataAbsoluteOffset, entry.dataAbsoluteOffset + entry.size)
  );
}

/**
 * Rebuilds a Wwise .bnk SoundBank with replacement WEM payloads (keyed by Wwise ShortID).
 * Supports replacement audio of any size, recalculating DIDX offsets and 16-byte DATA alignment
 * while keeping BKHD, HIRC, STID, and all other chunks bit-identical.
 */
export function repackBnkBuffer(
  originalBuf: Buffer,
  replacements: Map<number, Buffer>
): { buffer: Buffer; replacedCount: number } {
  const parsed = parseBnkBuffer(originalBuf);
  const le = parsed.endian === 'little';

  if (parsed.entries.length === 0 || !parsed.hasData) {
    return { buffer: Buffer.from(originalBuf), replacedCount: 0 };
  }

  let replacedCount = 0;
  const newDidxEntries: Array<{ id: number; offset: number; size: number }> = [];
  const dataParts: Buffer[] = [];
  let runningOffset = 0;

  for (let i = 0; i < parsed.entries.length; i++) {
    const entry = parsed.entries[i];
    const replacement = replacements.get(entry.id);
    const payload = replacement ?? extractWemFromBnk(originalBuf, entry);
    if (replacement) replacedCount++;

    // Align subsequent entries to 16-byte boundaries (Wwise engine requirement)
    if (i > 0) {
      const rem = runningOffset % 16;
      if (rem !== 0) {
        const padLen = 16 - rem;
        dataParts.push(Buffer.alloc(padLen));
        runningOffset += padLen;
      }
    }

    newDidxEntries.push({
      id: entry.id,
      offset: runningOffset,
      size: payload.length,
    });
    dataParts.push(payload);
    runningOffset += payload.length;
  }

  const newDidxBuf = Buffer.alloc(newDidxEntries.length * 12);
  for (let i = 0; i < newDidxEntries.length; i++) {
    const e = newDidxEntries[i];
    const base = i * 12;
    writeU32(newDidxBuf, e.id, base, le);
    writeU32(newDidxBuf, e.offset, base + 4, le);
    writeU32(newDidxBuf, e.size, base + 8, le);
  }

  const newDataBuf = Buffer.concat(dataParts);
  const outputChunks: Buffer[] = [];

  for (const chunk of parsed.chunks) {
    let body = chunk.data;
    if (chunk.tag === 'DIDX') {
      body = newDidxBuf;
    } else if (chunk.tag === 'DATA') {
      body = newDataBuf;
    }

    const header = Buffer.alloc(8);
    header.write(chunk.tag, 0, 4, 'ascii');
    writeU32(header, body.length, 4, le);
    outputChunks.push(header, body);
  }

  return {
    buffer: Buffer.concat(outputChunks),
    replacedCount,
  };
}
