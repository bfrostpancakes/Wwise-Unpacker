import { describe, it, expect } from 'vitest';
import { AudioEntry } from '../shared/types';
import {
  canAcceptRowDragOver,
  createPendingReplacement,
  enqueueOverwriteItems,
  isFileDragEvent,
  isReplacementAudioFileName,
  isSingleRowReplacementDrop,
  resolveOverwriteDecision,
} from './replacementFlow';

function makeEntry(overrides: Partial<AudioEntry> = {}): AudioEntry {
  const id = overrides.id ?? 29149487;
  return {
    uid: `arch::${id}`,
    archiveId: 'arch',
    archivePath: 'C:\\sounds_sfx.pck',
    archiveName: 'sounds_sfx.pck',
    containerType: 'pck',
    kind: 'wem',
    id,
    idHex: `0x${id.toString(16).toUpperCase().padStart(8, '0')}`,
    language: 'sfx',
    cueName: '',
    codec: 'vorbis',
    formatTag: 0xffff,
    channels: 1,
    sampleRate: 48000,
    durationSec: 1.7,
    size: 16500,
    offset: 0,
    replacementPath: null,
    replacementName: null,
    replacementSize: null,
    ...overrides,
  };
}

describe('replacementFlow drag helpers', () => {
  it('detects file drag types without triggering on internal drags', () => {
    expect(isFileDragEvent(['Files'])).toBe(true);
    expect(isFileDragEvent(['text/plain', 'Files'])).toBe(true);
    expect(isFileDragEvent(['text/plain'])).toBe(false);
    expect(isFileDragEvent([])).toBe(false);
    expect(isFileDragEvent(null)).toBe(false);
  });

  it('recognizes replacement audio extensions and rejects containers/folders', () => {
    expect(isReplacementAudioFileName('29149487.ogg')).toBe(true);
    expect(isReplacementAudioFileName('TRACK.WAV')).toBe(true);
    expect(isReplacementAudioFileName('sound.wem')).toBe(true);
    expect(isReplacementAudioFileName('sounds_sfx.pck')).toBe(false);
    expect(isReplacementAudioFileName('Init.bnk')).toBe(false);
    expect(isReplacementAudioFileName('AudioFolder')).toBe(false);
    expect(isReplacementAudioFileName('.ogg')).toBe(false);
  });

  it('validates single-file row dragover and single audio row drop', () => {
    expect(canAcceptRowDragOver({ types: ['Files'], items: [{ kind: 'file' }] })).toBe(true);
    expect(canAcceptRowDragOver({ types: ['Files'], items: [{ kind: 'file' }, { kind: 'file' }] })).toBe(false);
    expect(canAcceptRowDragOver({ types: ['text/plain'], items: [{ kind: 'string' }] })).toBe(false);
    expect(canAcceptRowDragOver({ types: ['Files'], items: [] })).toBe(true);

    expect(isSingleRowReplacementDrop([{ name: '29149487.ogg' }])).toBe(true);
    expect(isSingleRowReplacementDrop([{ name: 'sounds_sfx.pck' }])).toBe(false);
    expect(isSingleRowReplacementDrop([{ name: 'Replacements' }])).toBe(false);
    expect(isSingleRowReplacementDrop([{ name: 'a.ogg' }, { name: 'b.ogg' }])).toBe(false);
  });
});

describe('replacementFlow overwrite confirmation queue', () => {
  const item1 = createPendingReplacement(makeEntry({ id: 29149487 }), 'C:\\r\\29149487.ogg', '29149487.ogg', 16500);
  const item2 = createPendingReplacement(
    makeEntry({ id: 689241767, replacementPath: 'C:\\old.wav', replacementName: 'old.wav', replacementSize: 12000 }),
    'C:\\r\\689241767.ogg',
    '689241767.ogg',
    16600
  );
  const item3 = createPendingReplacement(makeEntry({ id: 1058291472 }), 'C:\\r\\1058291472.ogg', '1058291472.ogg', 6710);

  it('handles single item Yes and No decisions', () => {
    const batch = enqueueOverwriteItems(null, [item1])!;
    const yesRes = resolveOverwriteDecision(batch, 'yes');
    expect(yesRes.nextState).toBeNull();
    expect(yesRes.toApply).toEqual([item1]);
    expect(yesRes.completedSummary).toEqual({
      appliedCount: 1,
      skippedCount: 0,
      totalCount: 1,
      lastApplied: item1,
      lastSkipped: null,
    });

    const noRes = resolveOverwriteDecision(batch, 'no');
    expect(noRes.nextState).toBeNull();
    expect(noRes.toApply).toEqual([]);
    expect(noRes.completedSummary).toEqual({
      appliedCount: 0,
      skippedCount: 1,
      totalCount: 1,
      lastApplied: null,
      lastSkipped: item1,
    });
  });

  it('steps through mixed Yes/No batch decisions and reports summary at completion', () => {
    const b0 = enqueueOverwriteItems(null, [item1, item2, item3])!;
    const r1 = resolveOverwriteDecision(b0, 'yes');
    expect(r1.toApply).toEqual([item1]);
    expect(r1.completedSummary).toBeNull();
    expect(r1.nextState?.index).toBe(1);

    const r2 = resolveOverwriteDecision(r1.nextState!, 'no');
    expect(r2.toApply).toEqual([]);
    expect(r2.nextState?.index).toBe(2);

    const r3 = resolveOverwriteDecision(r2.nextState!, 'yes');
    expect(r3.toApply).toEqual([item3]);
    expect(r3.nextState).toBeNull();
    expect(r3.completedSummary).toEqual({
      appliedCount: 2,
      skippedCount: 1,
      totalCount: 3,
      lastApplied: item3,
      lastSkipped: null,
    });
  });

  it('supports Yes to All, No to All, and appending to an active batch', () => {
    const b0 = enqueueOverwriteItems(null, [item1, item2, item3])!;
    const afterSkip = resolveOverwriteDecision(b0, 'no');

    const yesAll = resolveOverwriteDecision(afterSkip.nextState!, 'yes-all');
    expect(yesAll.nextState).toBeNull();
    expect(yesAll.toApply).toEqual([item2, item3]);
    expect(yesAll.completedSummary?.appliedCount).toBe(2);
    expect(yesAll.completedSummary?.skippedCount).toBe(1);

    const noAll = resolveOverwriteDecision(afterSkip.nextState!, 'no-all');
    expect(noAll.nextState).toBeNull();
    expect(noAll.toApply).toEqual([]);
    expect(noAll.completedSummary?.appliedCount).toBe(0);
    expect(noAll.completedSummary?.skippedCount).toBe(3);

    const appended = enqueueOverwriteItems(enqueueOverwriteItems(null, [item1]), [item2, item3])!;
    expect(appended.queue).toEqual([item1, item2, item3]);
  });
});
