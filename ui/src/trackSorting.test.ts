import { describe, it, expect } from 'vitest';
import { AudioEntry } from '../shared/types';
import { nextSortState, sortAudioEntries } from './trackSorting';

function makeEntry(overrides: Partial<AudioEntry>): AudioEntry {
  const id = overrides.id ?? 100;
  return {
    uid: `arch::${id}`,
    archiveId: 'arch',
    archivePath: 'C:\\test.pck',
    archiveName: 'test.pck',
    containerType: 'pck',
    kind: 'wem',
    id,
    idHex: `0x${id.toString(16).toUpperCase().padStart(8, '0')}`,
    language: 'SFX',
    cueName: '',
    codec: 'vorbis',
    formatTag: 0xffff,
    channels: 2,
    sampleRate: 48000,
    durationSec: 1.0,
    size: 1000,
    offset: 0,
    replacementPath: null,
    replacementName: null,
    replacementSize: null,
    ...overrides,
  };
}

describe('trackSorting', () => {
  const sample: AudioEntry[] = [
    makeEntry({
      id: 300,
      cueName: 'VO_Chapter10',
      language: 'English(US)',
      codec: 'vorbis',
      durationSec: null,
      size: 5000,
    }),
    makeEntry({
      id: 100,
      cueName: 'VO_Chapter2',
      language: 'SFX',
      codec: 'opus',
      durationSec: 12.5,
      size: 1200,
      replacementPath: 'C:\\custom.wav',
      replacementName: 'A_CustomLine.wav',
      replacementSize: 9000,
    }),
    makeEntry({
      id: 200,
      cueName: '',
      language: 'French(France)',
      codec: 'pcm',
      durationSec: 2.0,
      size: 3000,
    }),
  ];

  it('cycles sort state asc -> desc -> cleared when clicking the same column', () => {
    const s1 = nextSortState({ field: null, direction: 'asc' }, 'size');
    expect(s1).toEqual({ field: 'size', direction: 'asc' });

    const s2 = nextSortState(s1, 'size');
    expect(s2).toEqual({ field: 'size', direction: 'desc' });

    const s3 = nextSortState(s2, 'size');
    expect(s3).toEqual({ field: null, direction: 'asc' });

    const s4 = nextSortState(s2, 'duration');
    expect(s4).toEqual({ field: 'duration', direction: 'asc' });
  });

  it('sorts by id ascending and descending', () => {
    expect(sortAudioEntries(sample, 'id', 'asc').map((e) => e.id)).toEqual([100, 200, 300]);
    expect(sortAudioEntries(sample, 'id', 'desc').map((e) => e.id)).toEqual([300, 200, 100]);
  });

  it('sorts by duration while keeping null durations at the bottom in both directions', () => {
    expect(sortAudioEntries(sample, 'duration', 'asc').map((e) => e.id)).toEqual([200, 100, 300]);
    expect(sortAudioEntries(sample, 'duration', 'desc').map((e) => e.id)).toEqual([100, 200, 300]);
  });

  it('sorts by effective size (including replacementSize)', () => {
    expect(sortAudioEntries(sample, 'size', 'asc').map((e) => e.id)).toEqual([200, 300, 100]);
    expect(sortAudioEntries(sample, 'size', 'desc').map((e) => e.id)).toEqual([100, 300, 200]);
  });

  it('sorts by cue/replacement name naturally while keeping unnamed rows at bottom', () => {
    expect(sortAudioEntries(sample, 'cue', 'asc').map((e) => e.id)).toEqual([100, 300, 200]);
    expect(sortAudioEntries(sample, 'cue', 'desc').map((e) => e.id)).toEqual([300, 100, 200]);
  });

  it('sorts by language, codec, and modified status', () => {
    expect(sortAudioEntries(sample, 'language', 'asc').map((e) => e.id)).toEqual([300, 200, 100]);
    expect(sortAudioEntries(sample, 'codec', 'asc').map((e) => e.id)).toEqual([100, 200, 300]);
    expect(sortAudioEntries(sample, 'modified', 'desc').map((e) => e.id)[0]).toBe(100);
  });

  it('sorts by Wwise context, channels, and acoustic crest while pinning missing values to bottom', () => {
    const rich: AudioEntry[] = [
      makeEntry({
        id: 1,
        channels: 2,
        wwiseContext: { eventNames: ['Play_Sword_Swing'], bankName: 'Combat' },
        acousticProfile: { peakDb: -2, rmsDb: -10, crestDb: 8.0, attackRatio: 0.4, tag: 'general' },
      }),
      makeEntry({
        id: 2,
        channels: 1,
        wwiseContext: { eventNames: ['Play_Flintlock_Shot'], bankName: 'Weapons' },
        acousticProfile: { peakDb: -0.5, rmsDb: -18, crestDb: 17.5, attackRatio: 0.72, tag: 'shot-impact' },
      }),
      makeEntry({
        id: 3,
        channels: 6,
      }),
    ];

    expect(sortAudioEntries(rich, 'context', 'asc').map((e) => e.id)).toEqual([2, 1, 3]);
    expect(sortAudioEntries(rich, 'context', 'desc').map((e) => e.id)).toEqual([1, 2, 3]);
    expect(sortAudioEntries(rich, 'channels', 'asc').map((e) => e.id)).toEqual([2, 1, 3]);
    expect(sortAudioEntries(rich, 'signal', 'desc').map((e) => e.id)).toEqual([2, 1, 3]);
    expect(sortAudioEntries(rich, 'signal', 'asc').map((e) => e.id)).toEqual([1, 2, 3]);
  });
});
