import { AcousticTag, WemCodec, WwiseContainerKind } from '../shared/types';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val < 10 && idx > 0 ? val.toFixed(2) : val < 100 && idx > 0 ? val.toFixed(1) : Math.round(val)} ${units[idx]}`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  if (mins === 0 && seconds < 10) {
    return `${seconds.toFixed(1)}s`;
  }
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function codecLabel(codec: WemCodec): string {
  switch (codec) {
    case 'vorbis':
      return 'VORBIS';
    case 'opus':
      return 'OPUS';
    case 'pcm':
      return 'PCM';
    case 'adpcm':
      return 'ADPCM';
    case 'ptadpcm':
      return 'PTADPCM';
    case 'aac':
      return 'AAC';
    default:
      return 'WEM';
  }
}

export function formatHexId(id: number): string {
  return `0x${(id >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

export function formatBankLabel(bankId?: number, bankName?: string): string {
  if (bankName) return bankName;
  if (bankId) return `BNK ${formatHexId(bankId)}`;
  return 'Unlinked';
}

export function formatContainerKind(kind?: WwiseContainerKind): string {
  switch (kind) {
    case 'random-seq':
      return 'RanSeq';
    case 'switch':
      return 'Switch';
    case 'actor-mixer':
      return 'Mixer';
    case 'layer':
      return 'Layer';
    case 'music-segment':
      return 'MusicSeg';
    case 'music-container':
      return 'Music';
    default:
      return 'Grp';
  }
}

export function formatAcousticTag(tag: AcousticTag): string {
  switch (tag) {
    case 'shot-impact':
      return 'Shot / Impact';
    case 'transient-foley':
      return 'Short Foley';
    case 'loop-ambience':
      return 'Sustained / Loop';
    default:
      return 'General';
  }
}

export function formatChannels(channels: number): string {
  if (!channels || channels <= 0) return '—';
  return `${channels}ch`;
}

