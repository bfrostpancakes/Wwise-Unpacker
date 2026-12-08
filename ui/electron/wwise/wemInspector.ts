import { WemCodec } from '../../shared/types';

export interface WemHeaderInfo {
  isValid: boolean;
  endian: 'little' | 'big';
  formatTag: number;
  codec: WemCodec;
  channels: number;
  sampleRate: number;
  avgBytesPerSec: number;
  bitsPerSample: number;
  dataSize: number;
  durationSec: number | null;
  cueName: string;
}

export function classifyWemFormatTag(formatTag: number): WemCodec {
  switch (formatTag) {
    case 0xffff:
      return 'vorbis';
    case 0x3039:
    case 0x3040:
    case 0x3041:
      return 'opus';
    case 0x0001:
    case 0xfffe:
      return 'pcm';
    case 0x0002:
    case 0x0069:
      return 'adpcm';
    case 0x8311:
      return 'ptadpcm';
    case 0xaac0:
      return 'aac';
    default:
      return 'unknown';
  }
}

function readU16(buf: Buffer, offset: number, le: boolean): number {
  return le ? buf.readUInt16LE(offset) : buf.readUInt16BE(offset);
}

function readU32(buf: Buffer, offset: number, le: boolean): number {
  return le ? buf.readUInt32LE(offset) : buf.readUInt32BE(offset);
}

export function inspectWemBuffer(buf: Buffer, totalByteLength?: number): WemHeaderInfo {
  const empty: WemHeaderInfo = {
    isValid: false,
    endian: 'little',
    formatTag: 0,
    codec: 'unknown',
    channels: 0,
    sampleRate: 0,
    avgBytesPerSec: 0,
    bitsPerSample: 0,
    dataSize: 0,
    durationSec: null,
    cueName: '',
  };

  if (buf.length < 16) return empty;
  const magic = buf.toString('ascii', 0, 4);
  if ((magic !== 'RIFF' && magic !== 'RIFX') || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return empty;
  }

  const le = magic === 'RIFF';
  let formatTag = 0;
  let channels = 0;
  let sampleRate = 0;
  let avgBytesPerSec = 0;
  let bitsPerSample = 0;
  let dataSize = 0;
  let vorbisTotalSamples = 0;
  let cueName = '';

  let pos = 12;
  while (pos + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', pos, pos + 4);
    const chunkSize = readU32(buf, pos + 4, le);
    const bodyStart = pos + 8;

    if (chunkId === 'fmt ' && bodyStart + 16 <= buf.length) {
      formatTag = readU16(buf, bodyStart, le);
      channels = readU16(buf, bodyStart + 2, le);
      sampleRate = readU32(buf, bodyStart + 4, le);
      avgBytesPerSec = readU32(buf, bodyStart + 8, le);
      bitsPerSample = readU16(buf, bodyStart + 14, le);
      if (formatTag === 0xffff && chunkSize >= 28 && bodyStart + 28 <= buf.length) {
        const samples = readU32(buf, bodyStart + 24, le);
        if (samples > 0 && sampleRate > 0) vorbisTotalSamples = samples;
      }
    } else if (chunkId === 'LIST' && bodyStart + 16 <= buf.length) {
      if (
        buf.toString('ascii', bodyStart, bodyStart + 4) === 'adtl' &&
        buf.toString('ascii', bodyStart + 4, bodyStart + 8) === 'labl'
      ) {
        const labelSize = readU32(buf, bodyStart + 8, le);
        const textLen = Math.max(0, labelSize - 4);
        const textEnd = Math.min(buf.length, bodyStart + 16 + textLen);
        cueName = buf.toString('utf8', bodyStart + 16, textEnd).replace(/\0+$/g, '').trim();
      }
    } else if (chunkId === 'data') {
      dataSize = chunkSize;
      break;
    }

    const nextPos = bodyStart + chunkSize + (chunkSize & 1);
    if (nextPos <= pos) break;
    pos = nextPos;
  }

  let durationSec: number | null = null;
  if (vorbisTotalSamples > 0 && sampleRate > 0) {
    durationSec = vorbisTotalSamples / sampleRate;
  } else if (dataSize > 0 && avgBytesPerSec > 0) {
    durationSec = dataSize / avgBytesPerSec;
  } else if (totalByteLength && avgBytesPerSec > 0) {
    durationSec = Math.max(0, totalByteLength - 64) / avgBytesPerSec;
  }
  if (durationSec !== null && (!Number.isFinite(durationSec) || durationSec > 86400)) {
    durationSec = null;
  }

  return {
    isValid: true,
    endian: le ? 'little' : 'big',
    formatTag,
    codec: classifyWemFormatTag(formatTag),
    channels,
    sampleRate,
    avgBytesPerSec,
    bitsPerSample,
    dataSize,
    durationSec,
    cueName,
  };
}

export function buildWwisePcmWem(pcmWav: Buffer): Buffer {
  if (pcmWav.length < 44 || pcmWav.toString('ascii', 0, 4) !== 'RIFF') {
    throw new Error('Input must be a valid RIFF PCM WAV file.');
  }
  let channels = 2;
  let sampleRate = 48000;
  let bitsPerSample = 16;
  let audioData: Buffer | null = null;

  let pos = 12;
  while (pos + 8 <= pcmWav.length) {
    const id = pcmWav.toString('ascii', pos, pos + 4);
    const size = pcmWav.readUInt32LE(pos + 4);
    const start = pos + 8;
    if (id === 'fmt ' && start + 16 <= pcmWav.length) {
      const fmtTag = pcmWav.readUInt16LE(start);
      if (fmtTag !== 1 && fmtTag !== 0xfffe) {
        throw new Error(`Expected PCM WAV (formatTag 1), got 0x${fmtTag.toString(16)}`);
      }
      channels = pcmWav.readUInt16LE(start + 2);
      sampleRate = pcmWav.readUInt32LE(start + 4);
      bitsPerSample = pcmWav.readUInt16LE(start + 14);
    } else if (id === 'data') {
      audioData = pcmWav.subarray(start, Math.min(pcmWav.length, start + size));
      break;
    }
    const next = start + size + (size & 1);
    if (next <= pos) break;
    pos = next;
  }

  if (!audioData) throw new Error('PCM WAV missing data chunk.');

  const blockAlign = channels * (bitsPerSample / 8);
  const avgBytesPerSec = sampleRate * blockAlign;
  const channelMask = channels === 1 ? 0x04 : channels === 6 ? 0x3f : 0x03;

  const fmtChunk = Buffer.alloc(32);
  fmtChunk.write('fmt ', 0, 'ascii');
  fmtChunk.writeUInt32LE(24, 4);
  fmtChunk.writeUInt16LE(0xfffe, 8);
  fmtChunk.writeUInt16LE(channels, 10);
  fmtChunk.writeUInt32LE(sampleRate, 12);
  fmtChunk.writeUInt32LE(avgBytesPerSec, 16);
  fmtChunk.writeUInt16LE(blockAlign, 20);
  fmtChunk.writeUInt16LE(bitsPerSample, 22);
  fmtChunk.writeUInt16LE(6, 24);
  fmtChunk.writeUInt16LE(0, 26);
  fmtChunk.writeUInt32LE(channelMask, 28);

  const dataHeader = Buffer.alloc(8);
  dataHeader.write('data', 0, 'ascii');
  dataHeader.writeUInt32LE(audioData.length, 4);

  const riffHeader = Buffer.alloc(12);
  riffHeader.write('RIFF', 0, 'ascii');
  riffHeader.writeUInt32LE(4 + fmtChunk.length + dataHeader.length + audioData.length, 4);
  riffHeader.write('WAVE', 8, 'ascii');

  return Buffer.concat([riffHeader, fmtChunk, dataHeader, audioData]);
}
