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

/**
 * Maps a Wwise `.wem` RIFF `fmt ` formatTag to its runtime `AkBankSourceData.ulPluginID`
 * (`(codecId << 16) | (companyId << 4) | AkPluginTypeCodec(1)`).
 */
export function wemFormatTagToPluginId(formatTag: number): number | null {
  switch (formatTag) {
    case 0x0001:
    case 0xfffe:
      return 0x00010001; // AKCODECID_PCM (1)
    case 0x0002:
    case 0x0069:
      return 0x00020001; // AKCODECID_ADPCM (2)
    case 0xffff:
      return 0x00040001; // AKCODECID_VORBIS (4)
    case 0xaac0:
      return 0x000a0001; // AKCODECID_AAC (10)
    case 0x3039:
      return 0x00110001; // AKCODECID_OPUSNX (17)
    case 0x3040:
      return 0x00130001; // AKCODECID_OPUS (19)
    case 0x8311:
      return 0x00130001; // AKCODECID_PTADPCM (19)
    case 0x3041:
      return 0x00140001; // AKCODECID_OPUS_WEM (20)
    default:
      return null;
  }
}

/**
 * Resolves the target Wwise `ulPluginID` for a replacement `.wem` buffer.
 * Returns null if the buffer is not a recognized Wwise codec stream.
 */
export function resolveWemPluginId(wemBuf: Buffer): number | null {
  const info = inspectWemBuffer(wemBuf, wemBuf.length);
  if (!info.isValid) return null;
  return wemFormatTagToPluginId(info.formatTag);
}

/**
 * Classifies a Wwise `ulPluginID` codec value (with pluginType == 1) into a WemCodec family.
 */
export function classifyWwisePluginId(pluginId: number): WemCodec {
  if ((pluginId & 0x0f) !== 1) return 'unknown';
  const codecId = (pluginId >>> 16) & 0xffff;
  switch (codecId) {
    case 1:
      return 'pcm';
    case 2:
      return 'adpcm';
    case 4:
      return 'vorbis';
    case 10:
      return 'aac';
    case 17:
    case 20:
      return 'opus';
    case 19:
      // 19 is shared historically by Wwise Opus (2019.2) and Switch PTADPCM
      return 'opus';
    default:
      return 'unknown';
  }
}

/**
 * Computes an engine-safe prefetch byte prefix length for a `PrefetchStreaming` WEM.
 * Ensures the entire header is included and PCM payloads stay aligned to `blockAlign`.
 */
export function computeWemPrefetchLength(wemBuf: Buffer, originalPrefetchSize: number): number {
  if (wemBuf.length === 0) return 0;
  const info = inspectWemBuffer(wemBuf, wemBuf.length);
  if (!info.isValid) {
    return Math.min(wemBuf.length, Math.max(64, originalPrefetchSize));
  }

  const le = info.endian === 'little';
  let dataPayloadStart = 64;
  let blockAlign = Math.max(1, info.channels * Math.max(1, Math.floor(info.bitsPerSample / 8)));
  let pos = 12;
  while (pos + 8 <= wemBuf.length) {
    const id = wemBuf.toString('ascii', pos, pos + 4);
    const size = readU32(wemBuf, pos + 4, le);
    const bodyStart = pos + 8;
    if (id === 'fmt ' && bodyStart + 16 <= wemBuf.length) {
      const ba = readU16(wemBuf, bodyStart + 12, le);
      if (ba > 0) blockAlign = ba;
    } else if (id === 'data') {
      dataPayloadStart = bodyStart;
      break;
    }
    const next = bodyStart + size + (size & 1);
    if (next <= pos) break;
    pos = next;
  }

  if (info.codec === 'pcm') {
    const minTarget = Math.max(originalPrefetchSize, dataPayloadStart + 8192);
    if (wemBuf.length <= minTarget) return wemBuf.length;
    const sampleBytes = Math.max(blockAlign, minTarget - dataPayloadStart);
    const alignedSamples = Math.floor(sampleBytes / blockAlign) * blockAlign;
    return Math.min(wemBuf.length, dataPayloadStart + Math.max(blockAlign, alignedSamples));
  }

  // Compressed codecs (Vorbis, Opus, ADPCM): include at least original prefetch size or 16 KB
  // so seek tables and codec setup packets remain intact in the prefetch snippet.
  const target = Math.max(originalPrefetchSize, dataPayloadStart + 16384);
  return Math.min(wemBuf.length, target);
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

export interface WwiseStreamDetection {
  isWwise: boolean;
  info: WemHeaderInfo;
  reason?: string;
}

const MS_EXTENSIBLE_GUID_TAIL = Buffer.from([
  0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
]);

const WWISE_EXCLUSIVE_FORMAT_TAGS = new Set([
  0xffff, // Wwise Vorbis
  0x8311, // Wwise PTADPCM
  0x3039, // Wwise Opus NX
  0x3040, // Wwise Opus
  0x3041, // WEM Opus
  0xaac0, // Wwise AAC
  0xfff0, // Wwise DSP
  0xfffb, // Wwise HEVAG
  0xfffc, // Wwise ATRAC9
  0x0165, // Wwise XMA2
  0x0166, // Wwise XMA2 (fmt)
]);

const WWISE_EXCLUSIVE_CHUNKS = new Set(['vorb', 'akd ', 'XMA2', 'WiiH']);

function hasMsExtensibleGuidTail(buf: Buffer, guidOffset: number): boolean {
  if (guidOffset + 16 > buf.length) return false;
  return buf.subarray(guidOffset + 4, guidOffset + 16).equals(MS_EXTENSIBLE_GUID_TAIL);
}

/**
 * Distinguishes Wwise RIFF/RIFX streams (including ones saved with a `.wav` extension
 * by wavescan.bms, bnkextr, or QuickBMS) from standard RIFF WAV files.
 */
export function isWwiseStreamBuffer(buf: Buffer, fileExt?: string): WwiseStreamDetection {
  const info = inspectWemBuffer(buf, buf.length);
  if (buf.length < 16) return { isWwise: false, info };

  const magic = buf.toString('ascii', 0, 4);
  const riffType = buf.toString('ascii', 8, 12);
  if ((magic !== 'RIFF' && magic !== 'RIFX') || (riffType !== 'WAVE' && riffType !== 'XWMA')) {
    return { isWwise: false, info };
  }

  const le = magic === 'RIFF';
  if (fileExt?.toLowerCase() === '.wem') {
    return { isWwise: true, info, reason: 'wem-extension' };
  }
  if (riffType === 'XWMA') {
    return { isWwise: true, info, reason: 'wwise-xwma' };
  }

  let fmtSize = 0;
  let fmtBodyStart = -1;
  let formatTag = 0;
  let channels = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;
  let cbSize = 0;

  let pos = 12;
  while (pos + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', pos, pos + 4);
    const chunkSize = readU32(buf, pos + 4, le);
    const bodyStart = pos + 8;

    if (WWISE_EXCLUSIVE_CHUNKS.has(chunkId)) {
      return { isWwise: true, info, reason: `chunk:${chunkId.trim()}` };
    }

    if (chunkId === 'fmt ' && bodyStart + 16 <= buf.length) {
      fmtSize = chunkSize;
      fmtBodyStart = bodyStart;
      formatTag = readU16(buf, bodyStart, le);
      channels = readU16(buf, bodyStart + 2, le);
      blockAlign = readU16(buf, bodyStart + 12, le);
      bitsPerSample = readU16(buf, bodyStart + 14, le);
      if (chunkSize >= 18 && bodyStart + 18 <= buf.length) {
        cbSize = readU16(buf, bodyStart + 16, le);
      }
    } else if (chunkId === 'data') {
      break;
    }

    const nextPos = bodyStart + chunkSize + (chunkSize & 1);
    if (nextPos <= pos) break;
    pos = nextPos;
  }

  if (fmtBodyStart < 0) {
    return { isWwise: false, info };
  }

  if (WWISE_EXCLUSIVE_FORMAT_TAGS.has(formatTag)) {
    return { isWwise: true, info, reason: `formatTag:0x${formatTag.toString(16)}` };
  }

  // Wwise Authoring PCM uses 0xFFFE with a 24-byte fmt chunk (cbSize = 6) and no 16-byte SubFormat GUID.
  // Standard Microsoft WAVE_FORMAT_EXTENSIBLE always has fmtSize >= 40, cbSize >= 22, and the MS GUID tail.
  if (formatTag === 0xfffe) {
    const isStandardExtensible =
      le && fmtSize >= 40 && cbSize >= 22 && hasMsExtensibleGuidTail(buf, fmtBodyStart + 24);
    if (!isStandardExtensible) {
      return { isWwise: true, info, reason: 'wwise-pcm-0xfffe' };
    }
  }

  // Wwise reuses 0x0002 (MS-ADPCM in standard WAV) for Wwise IMA ADPCM, DSP, or Switch PTADPCM.
  // Standard MS-ADPCM has cbSize = 32 (fmtSize = 50, 7 predictor pairs) and blockAlign != 36 * channels.
  if (formatTag === 0x0002) {
    const isWwiseIma =
      bitsPerSample === 4 &&
      channels > 0 &&
      blockAlign === 0x24 * channels &&
      (fmtSize === 0x14 || fmtSize === 0x18 || fmtSize === 0x28);
    const isWwisePtAdpcm = channels > 0 && blockAlign === 0x104 * channels;
    const isWwiseDsp = channels > 0 && cbSize === 0x0c + channels * 0x2e;
    if (isWwiseIma || isWwisePtAdpcm || isWwiseDsp || !le) {
      return { isWwise: true, info, reason: 'wwise-adpcm-0x0002' };
    }
  }

  // 0x0069 is older Wwise / Xbox IMA ADPCM, decoded accurately by vgmstream.
  if (formatTag === 0x0069) {
    return { isWwise: true, info, reason: 'wwise-ima-0x0069' };
  }

  // Big-endian RIFX Wwise XWMA
  if (!le && (formatTag === 0x0161 || formatTag === 0x0162)) {
    return { isWwise: true, info, reason: 'wwise-rifx-xwma' };
  }

  return { isWwise: false, info };
}


/**
 * Inspects a little-endian RIFF WAV header to check whether it uses 32-bit or 64-bit IEEE float samples.
 */
export function isIeeeFloatWavHeader(buf: Buffer): boolean {
  if (
    buf.length < 28 ||
    buf.toString('ascii', 0, 4) !== 'RIFF' ||
    buf.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    return false;
  }
  let pos = 12;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const start = pos + 8;
    if (id === 'fmt ' && start + 16 <= buf.length) {
      const fmtTag = buf.readUInt16LE(start);
      const bitsPerSample = buf.readUInt16LE(start + 14);
      if (bitsPerSample !== 32 && bitsPerSample !== 64) return false;
      if (fmtTag === 0x0003) return true;
      if (fmtTag === 0xfffe && size >= 40 && start + 40 <= buf.length) {
        const subFormatTag = buf.readUInt16LE(start + 24);
        return subFormatTag === 0x0003 && hasMsExtensibleGuidTail(buf, start + 24);
      }
      return false;
    }
    const next = start + size + (size & 1);
    if (next <= pos) break;
    pos = next;
  }
  return false;
}

/**
 * Sanitizes an IEEE float WAV buffer when it contains non-finite values (NaN/Infinity) or
 * unnormalized sample peaks > 1.0 (e.g., hot DAW bounces or int16-scaled float exports),
 * which would otherwise clip into severe static distortion when converted to 16-bit PCM.
 * Returns null if the buffer is not IEEE float or is already cleanly within [-1.0, 1.0].
 */
export function sanitizeFloatWavBuffer(buf: Buffer): Buffer | null {
  if (!isIeeeFloatWavHeader(buf)) return null;

  let bitsPerSample = 0;
  let dataStart = -1;
  let dataEnd = -1;

  let pos = 12;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const start = pos + 8;
    if (id === 'fmt ' && start + 16 <= buf.length) {
      bitsPerSample = buf.readUInt16LE(start + 14);
    } else if (id === 'data') {
      dataStart = start;
      dataEnd = Math.min(buf.length, start + size);
      break;
    }
    const next = start + size + (size & 1);
    if (next <= pos) break;
    pos = next;
  }

  if (dataStart < 0 || (bitsPerSample !== 32 && bitsPerSample !== 64)) return null;

  const stride = bitsPerSample / 8;
  const sampleCount = Math.floor((dataEnd - dataStart) / stride);
  if (sampleCount <= 0) return null;

  let maxAbs = 0;
  let hasNonFinite = false;

  for (let i = 0; i < sampleCount; i++) {
    const off = dataStart + i * stride;
    const val = stride === 4 ? buf.readFloatLE(off) : buf.readDoubleLE(off);
    if (!Number.isFinite(val)) {
      hasNonFinite = true;
      continue;
    }
    const abs = Math.abs(val);
    if (abs > maxAbs) maxAbs = abs;
  }

  if (!hasNonFinite && maxAbs <= 1.0) {
    return null;
  }

  const out = Buffer.from(buf);
  const scale = maxAbs > 1.0 ? 0.999 / maxAbs : 1.0;

  for (let i = 0; i < sampleCount; i++) {
    const off = dataStart + i * stride;
    const val = stride === 4 ? out.readFloatLE(off) : out.readDoubleLE(off);
    const fixed = Number.isFinite(val) ? val * scale : 0;
    if (stride === 4) out.writeFloatLE(fixed, off);
    else out.writeDoubleLE(fixed, off);
  }

  return out;
}

const WWISE_CHANNEL_MASKS: Record<number, number> = {
  1: 0x04,
  2: 0x03,
  3: 0x07,
  4: 0x33,
  5: 0x37,
  6: 0x3f,
  8: 0x63f,
};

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
  const channelMask = WWISE_CHANNEL_MASKS[channels] ?? 0x03;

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

  // Official Wwise PCM .wem files include a 12-byte JUNK chunk (size = 4) between
  // `fmt ` (ends at 44) and `data` (8-byte header) so PCM samples start at offset 64 (0x40),
  // satisfying Wwise's 16-byte SIMD/DMA alignment requirement for in-memory SoundBank PCM.
  const junkChunk = Buffer.alloc(12);
  junkChunk.write('JUNK', 0, 'ascii');
  junkChunk.writeUInt32LE(4, 4);

  const dataHeader = Buffer.alloc(8);
  dataHeader.write('data', 0, 'ascii');
  dataHeader.writeUInt32LE(audioData.length, 4);

  const riffHeader = Buffer.alloc(12);
  riffHeader.write('RIFF', 0, 'ascii');
  riffHeader.writeUInt32LE(
    4 + fmtChunk.length + junkChunk.length + dataHeader.length + audioData.length,
    4
  );
  riffHeader.write('WAVE', 8, 'ascii');

  return Buffer.concat([riffHeader, fmtChunk, junkChunk, dataHeader, audioData]);
}
