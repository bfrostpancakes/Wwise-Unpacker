import { describe, it, expect } from 'vitest';
import { AudioEntry } from '../shared/types';
import {
  computeScrollTopForRow,
  getAdjacentTrackEntry,
  isEditableOrFilterTarget,
  shouldInterceptTrackTabKey,
} from './trackNavigation';

function makeEntry(id: number): AudioEntry {
  return {
    uid: `arch::${id}`,
    archiveId: 'arch',
    archivePath: 'C:\\sounds_sfx.pck',
    archiveName: 'sounds_sfx.pck',
    containerType: 'pck',
    kind: 'wem',
    id,
    idHex: `0x${id.toString(16).toUpperCase().padStart(8, '0')}`,
    language: 'SFX',
    cueName: `Track_${id}`,
    codec: 'vorbis',
    formatTag: 0xffff,
    channels: 2,
    sampleRate: 48000,
    durationSec: 0.4,
    size: 4096,
    offset: 0,
    replacementPath: null,
    replacementName: null,
    replacementSize: null,
  };
}

describe('trackNavigation', () => {
  const tracks = [makeEntry(10), makeEntry(20), makeEntry(30)];

  it('distinguishes text/select inputs from buttons, checkboxes, and range sliders', () => {
    expect(isEditableOrFilterTarget({ tagName: 'INPUT', type: 'text' })).toBe(true);
    expect(isEditableOrFilterTarget({ tagName: 'INPUT', type: 'search' })).toBe(true);
    expect(isEditableOrFilterTarget({ tagName: 'INPUT' })).toBe(true);
    expect(isEditableOrFilterTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isEditableOrFilterTarget({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isEditableOrFilterTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);

    expect(isEditableOrFilterTarget(null)).toBe(false);
    expect(isEditableOrFilterTarget({ tagName: 'BODY' })).toBe(false);
    expect(isEditableOrFilterTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(isEditableOrFilterTarget({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
    expect(isEditableOrFilterTarget({ tagName: 'INPUT', type: 'range' })).toBe(false);
  });

  it('intercepts Tab only when active in archive, unblocked, and outside filter inputs', () => {
    const base = {
      key: 'Tab',
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      keyboardBlocked: false,
      hasActiveTrackInArchive: true,
      visibleTrackCount: 3,
      target: { tagName: 'BUTTON' },
    };

    expect(shouldInterceptTrackTabKey(base)).toBe(true);
    expect(shouldInterceptTrackTabKey({ ...base, key: 'Enter' })).toBe(false);
    expect(shouldInterceptTrackTabKey({ ...base, ctrlKey: true })).toBe(false);
    expect(shouldInterceptTrackTabKey({ ...base, altKey: true })).toBe(false);
    expect(shouldInterceptTrackTabKey({ ...base, metaKey: true })).toBe(false);
    expect(shouldInterceptTrackTabKey({ ...base, keyboardBlocked: true })).toBe(false);
    expect(shouldInterceptTrackTabKey({ ...base, hasActiveTrackInArchive: false })).toBe(false);
    expect(shouldInterceptTrackTabKey({ ...base, visibleTrackCount: 0 })).toBe(false);
    expect(
      shouldInterceptTrackTabKey({ ...base, target: { tagName: 'INPUT', type: 'text' } })
    ).toBe(false);
    expect(shouldInterceptTrackTabKey({ ...base, target: { tagName: 'SELECT' } })).toBe(false);
  });

  it('steps forward/backward with wrap-around and handles filtered-out active entries', () => {
    expect(getAdjacentTrackEntry(tracks, 'arch::10', 1)).toEqual({ entry: tracks[1], index: 1 });
    expect(getAdjacentTrackEntry(tracks, 'arch::30', 1)).toEqual({ entry: tracks[0], index: 0 });
    expect(getAdjacentTrackEntry(tracks, 'arch::20', -1)).toEqual({ entry: tracks[0], index: 0 });
    expect(getAdjacentTrackEntry(tracks, 'arch::10', -1)).toEqual({ entry: tracks[2], index: 2 });

    expect(getAdjacentTrackEntry(tracks, 'arch::999', 1)).toEqual({ entry: tracks[0], index: 0 });
    expect(getAdjacentTrackEntry(tracks, 'arch::999', -1)).toEqual({ entry: tracks[2], index: 2 });

    expect(getAdjacentTrackEntry([], 'arch::10', 1)).toBeNull();
    expect(getAdjacentTrackEntry([tracks[0]], 'arch::10', 1)).toEqual({
      entry: tracks[0],
      index: 0,
    });
  });

  it('computes minimal virtual scrollTop with 1-row lookahead and clean wrap jumps', () => {
    expect(
      computeScrollTopForRow({
        rowIndex: 4,
        rowHeight: 44,
        currentScrollTop: 0,
        viewportHeight: 440,
        totalRows: 100,
      })
    ).toBe(0);

    expect(
      computeScrollTopForRow({
        rowIndex: 9,
        rowHeight: 44,
        currentScrollTop: 0,
        viewportHeight: 440,
        totalRows: 100,
      })
    ).toBe(44);

    expect(
      computeScrollTopForRow({
        rowIndex: 10,
        rowHeight: 44,
        currentScrollTop: 440,
        viewportHeight: 440,
        totalRows: 100,
      })
    ).toBe(396);

    expect(
      computeScrollTopForRow({
        rowIndex: 0,
        rowHeight: 44,
        currentScrollTop: 39600,
        viewportHeight: 440,
        totalRows: 1000,
      })
    ).toBe(0);

    expect(
      computeScrollTopForRow({
        rowIndex: 999,
        rowHeight: 44,
        currentScrollTop: 0,
        viewportHeight: 440,
        totalRows: 1000,
      })
    ).toBe(1000 * 44 - 440);
  });
});
