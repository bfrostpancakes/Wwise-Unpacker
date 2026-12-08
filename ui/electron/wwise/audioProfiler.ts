import fs from 'node:fs';
import path from 'node:path';
import { AcousticProfile, AcousticTag } from '../../shared/types';

const DB_FLOOR = -96;

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function amplitudeToDb(amp: number): number {
  if (!Number.isFinite(amp) || amp <= 0) return DB_FLOOR;
  return Math.max(DB_FLOOR, Math.min(0, 20 * Math.log10(amp)));
}

export function classifyAcousticTag(params: {
  durationSec: number;
  peakDb: number;
  crestDb: number;
  attackRatio: number;
}): AcousticTag {
  const { durationSec, peakDb, crestDb, attackRatio } = params;
  if (durationSec >= 4.0 && attackRatio < 0.22 && crestDb < 16) {
    return 'loop-ambience';
  }
  if (
    durationSec <= 4.5 &&
    peakDb >= -14 &&
    ((crestDb >= 12.5 && attackRatio >= 0.35) || (crestDb >= 15.0 && attackRatio >= 0.22))
  ) {
    return 'shot-impact';
  }
  if (durationSec < 0.75 && (attackRatio >= 0.35 || crestDb >= 9.5)) {
    return 'transient-foley';
  }
  return 'general';
}

export function computeAcousticProfileFromWav(wavBuf: Buffer): AcousticProfile {
  if (
    wavBuf.length < 28 ||
    wavBuf.toString('ascii', 0, 4) !== 'RIFF' ||
    wavBuf.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new Error('Decoded audio is not a valid RIFF WAV buffer.');
  }

  let formatTag = 1;
  let channels = 1;
  let sampleRate = 48000;
  let bitsPerSample = 16;
  let dataStart = -1;
  let dataEnd = -1;

  let pos = 12;
  while (pos + 8 <= wavBuf.length) {
    const id = wavBuf.toString('ascii', pos, pos + 4);
    const size = wavBuf.readUInt32LE(pos + 4);
    const start = pos + 8;
    if (id === 'fmt ' && start + 16 <= wavBuf.length) {
      formatTag = wavBuf.readUInt16LE(start);
      channels = Math.max(1, wavBuf.readUInt16LE(start + 2));
      sampleRate = Math.max(1, wavBuf.readUInt32LE(start + 4));
      bitsPerSample = wavBuf.readUInt16LE(start + 14);
      if (formatTag === 0xfffe && size >= 40 && start + 40 <= wavBuf.length) {
        formatTag = wavBuf.readUInt16LE(start + 24);
      }
    } else if (id === 'data') {
      dataStart = start;
      dataEnd = Math.min(wavBuf.length, start + size);
      break;
    }
    const next = start + size + (size & 1);
    if (next <= pos) break;
    pos = next;
  }

  const empty: AcousticProfile = {
    peakDb: DB_FLOOR,
    rmsDb: DB_FLOOR,
    crestDb: 0,
    attackRatio: 0,
    tag: 'general',
  };
  if (dataStart < 0 || dataEnd <= dataStart) return empty;

  const bytesPerSample = Math.max(1, Math.floor(bitsPerSample / 8));
  const totalFrames = Math.floor((dataEnd - dataStart) / (bytesPerSample * channels));
  const totalSamples = totalFrames * channels;
  if (totalFrames <= 0 || totalSamples <= 0) return empty;

  const attackSampleLimit =
    Math.min(totalFrames, Math.max(1, Math.round(sampleRate * 0.15))) * channels;

  let maxAbs = 0;
  let sumSq = 0;
  let attackSumSq = 0;
  let sampleIdx = 0;

  const acc = (norm: number) => {
    const abs = norm < 0 ? -norm : norm;
    if (abs > maxAbs) maxAbs = abs;
    const sq = norm * norm;
    sumSq += sq;
    if (sampleIdx < attackSampleLimit) attackSumSq += sq;
    sampleIdx++;
  };

  if (formatTag === 1 && bitsPerSample === 16) {
    const inv = 1 / 32768;
    for (let off = dataStart; off + 1 < dataEnd && sampleIdx < totalSamples; off += 2) {
      acc(wavBuf.readInt16LE(off) * inv);
    }
  } else if (formatTag === 3 && bitsPerSample === 32) {
    for (let off = dataStart; off + 3 < dataEnd && sampleIdx < totalSamples; off += 4) {
      const v = wavBuf.readFloatLE(off);
      acc(Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);
    }
  } else if (formatTag === 1 && bitsPerSample === 24) {
    const inv = 1 / 8388608;
    for (let off = dataStart; off + 2 < dataEnd && sampleIdx < totalSamples; off += 3) {
      let v = wavBuf[off] | (wavBuf[off + 1] << 8) | (wavBuf[off + 2] << 16);
      if (v & 0x800000) v |= 0xff000000;
      acc(v * inv);
    }
  } else if (formatTag === 1 && bitsPerSample === 32) {
    const inv = 1 / 2147483648;
    for (let off = dataStart; off + 3 < dataEnd && sampleIdx < totalSamples; off += 4) {
      acc(wavBuf.readInt32LE(off) * inv);
    }
  } else {
    for (let off = dataStart; off < dataEnd && sampleIdx < totalSamples; off++) {
      acc((wavBuf[off] - 128) / 128);
    }
  }

  const peakDb = amplitudeToDb(maxAbs);
  const rmsDb = amplitudeToDb(Math.sqrt(sumSq / totalSamples));
  const crestDb = Math.max(0, peakDb - rmsDb);
  const attackRatio = sumSq > 1e-12 ? Math.max(0, Math.min(1, attackSumSq / sumSq)) : 0;

  return {
    peakDb: round1(peakDb),
    rmsDb: round1(rmsDb),
    crestDb: round1(crestDb),
    attackRatio: round3(attackRatio),
    tag: classifyAcousticTag({
      durationSec: totalFrames / sampleRate,
      peakDb,
      crestDb,
      attackRatio,
    }),
  };
}

export function getAnalysisCachePath(
  tempRoot: string,
  archiveId: string,
  fileSize: number,
  mtimeMs: number
): string {
  return path.join(tempRoot, 'analysis', `${archiveId}_${fileSize}_${Math.trunc(mtimeMs)}.json`);
}

export function loadAnalysisCache(cachePath: string): Record<string, AcousticProfile> {
  try {
    if (!fs.existsSync(cachePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, AcousticProfile>;
    }
  } catch {
    // Ignore corrupt cache
  }
  return {};
}

export function saveAnalysisCache(
  cachePath: string,
  profiles: Record<string, AcousticProfile>
): void {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    const tmp = `${cachePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(profiles), 'utf8');
    fs.renameSync(tmp, cachePath);
  } catch {
    // Ignore optional cache write error
  }
}
