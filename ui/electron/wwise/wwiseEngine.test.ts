import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterAll } from 'vitest';
import { buildWwisePcmWem, inspectWemBuffer } from './wemInspector';
import { parseBnkBuffer, repackBnkBuffer } from './bnkContainer';
import { parsePckFile } from './pckContainer';
import { repackPckFile } from './pckRepacker';
import { buildConversionSettingsWwu, buildWsourcesXml } from './wwiseCliEncoder';
import { getResolvedTools, getToolStatus } from './toolPaths';
import { ArchiveManager } from './archiveManager';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wwise-studio-test-'));

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makePcmWav(durationSamples: number, freqHz = 440, sampleRate = 48000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = durationSamples * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * blockAlign, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < durationSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 12000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

function makeSyntheticBnk(
  bankId: number,
  tracks: Array<{ id: number; wem: Buffer }>,
  hircPayload = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])
): Buffer {
  const bkhd = Buffer.alloc(16);
  bkhd.write('BKHD', 0, 'ascii');
  bkhd.writeUInt32LE(8, 4);
  bkhd.writeUInt32LE(134, 8);
  bkhd.writeUInt32LE(bankId, 12);

  const didxBody = Buffer.alloc(tracks.length * 12);
  const dataParts: Buffer[] = [];
  let offset = 0;
  tracks.forEach((t, i) => {
    if (i > 0 && offset % 16 !== 0) {
      const pad = 16 - (offset % 16);
      dataParts.push(Buffer.alloc(pad));
      offset += pad;
    }
    didxBody.writeUInt32LE(t.id, i * 12);
    didxBody.writeUInt32LE(offset, i * 12 + 4);
    didxBody.writeUInt32LE(t.wem.length, i * 12 + 8);
    dataParts.push(t.wem);
    offset += t.wem.length;
  });

  const didxHdr = Buffer.alloc(8);
  didxHdr.write('DIDX', 0, 'ascii');
  didxHdr.writeUInt32LE(didxBody.length, 4);

  const dataBody = Buffer.concat(dataParts);
  const dataHdr = Buffer.alloc(8);
  dataHdr.write('DATA', 0, 'ascii');
  dataHdr.writeUInt32LE(dataBody.length, 4);

  const hircHdr = Buffer.alloc(8);
  hircHdr.write('HIRC', 0, 'ascii');
  hircHdr.writeUInt32LE(hircPayload.length, 4);

  return Buffer.concat([bkhd, didxHdr, didxBody, dataHdr, dataBody, hircHdr, hircPayload]);
}

function makeSyntheticPck(
  banks: Array<{ id: number; langId: number; data: Buffer }>,
  wems: Array<{ id: number; langId: number; data: Buffer }>
): Buffer {
  // Language map: 2 languages: 0="sfx", 1="english(us)" (UTF-16LE)
  const str0 = Buffer.from('sfx\0', 'utf16le');
  const str1 = Buffer.from('english(us)\0', 'utf16le');
  const langMapHeaderSize = 4 + 2 * 8;
  const langMap = Buffer.alloc(langMapHeaderSize + str0.length + str1.length);
  langMap.writeUInt32LE(2, 0);
  langMap.writeUInt32LE(langMapHeaderSize, 4);
  langMap.writeUInt32LE(0, 8);
  langMap.writeUInt32LE(langMapHeaderSize + str0.length, 12);
  langMap.writeUInt32LE(1, 16);
  str0.copy(langMap, langMapHeaderSize);
  str1.copy(langMap, langMapHeaderSize + str0.length);

  const bnkTableSize = 4 + banks.length * 20;
  const wemTableSize = 4 + wems.length * 20;
  const headerSize = 16 + langMap.length + bnkTableSize + wemTableSize;
  const blockSize = 16;

  let curOffset = 8 + headerSize;
  const align16 = (n: number) => (n % blockSize === 0 ? n : n + (blockSize - (n % blockSize)));

  const parts: Buffer[] = [];
  const bnkTable = Buffer.alloc(bnkTableSize);
  bnkTable.writeUInt32LE(banks.length, 0);
  banks.forEach((b, i) => {
    curOffset = align16(curOffset);
    bnkTable.writeUInt32LE(b.id, 4 + i * 20);
    bnkTable.writeUInt32LE(blockSize, 4 + i * 20 + 4);
    bnkTable.writeUInt32LE(b.data.length, 4 + i * 20 + 8);
    bnkTable.writeUInt32LE(curOffset / blockSize, 4 + i * 20 + 12);
    bnkTable.writeUInt32LE(b.langId, 4 + i * 20 + 16);
    parts.push(Buffer.alloc(curOffset - (8 + headerSize + parts.reduce((s, p) => s + p.length, 0))));
    parts.push(b.data);
    curOffset += b.data.length;
  });

  const wemTable = Buffer.alloc(wemTableSize);
  wemTable.writeUInt32LE(wems.length, 0);
  wems.forEach((w, i) => {
    curOffset = align16(curOffset);
    wemTable.writeUInt32LE(w.id, 4 + i * 20);
    wemTable.writeUInt32LE(blockSize, 4 + i * 20 + 4);
    wemTable.writeUInt32LE(w.data.length, 4 + i * 20 + 8);
    wemTable.writeUInt32LE(curOffset / blockSize, 4 + i * 20 + 12);
    wemTable.writeUInt32LE(w.langId, 4 + i * 20 + 16);
    parts.push(Buffer.alloc(curOffset - (8 + headerSize + parts.reduce((s, p) => s + p.length, 0))));
    parts.push(w.data);
    curOffset += w.data.length;
  });

  const hdr = Buffer.alloc(24);
  hdr.write('AKPK', 0, 'ascii');
  hdr.writeUInt32LE(headerSize, 4);
  hdr.writeUInt32LE(1, 8);
  hdr.writeUInt32LE(langMap.length, 12);
  hdr.writeUInt32LE(bnkTable.length, 16);
  hdr.writeUInt32LE(wemTable.length, 20);

  return Buffer.concat([hdr, langMap, bnkTable, wemTable, ...parts]);
}

describe('Wwise Binary Engine & CLI Pipeline', () => {
  it('detects bundled tools including vgmstream-cli, ww2ogg, revorb, ffmpeg, quickbms', () => {
    const status = getToolStatus();
    expect(status.vgmstreamAvailable).toBe(true);
    expect(status.ww2oggAvailable).toBe(true);
    expect(status.revorbAvailable).toBe(true);
    expect(status.ffmpegAvailable).toBe(true);
    expect(status.quickbmsAvailable).toBe(true);
  });

  it('builds and inspects Wwise PCM .wem files accurately', () => {
    const wem = buildWwisePcmWem(makePcmWav(4800, 440, 48000));
    const info = inspectWemBuffer(wem, wem.length);
    expect(info.isValid).toBe(true);
    expect(info.codec).toBe('pcm');
    expect(info.formatTag).toBe(0xfffe);
    expect(info.sampleRate).toBe(48000);
    expect(info.channels).toBe(1);
    expect(info.durationSec).toBeCloseTo(0.1, 2);
  });

  it('generates Wwise Conversion Settings (.wwu) for Vorbis & WEM Opus and .wsources XML', () => {
    const wwu = buildConversionSettingsWwu();
    expect(wwu).toContain('PluginName="Vorbis"');
    expect(wwu).toContain('PluginName="WEM Opus"');
    expect(wwu).toContain('Name="Vorbis_High"');
    expect(wwu).toContain('Name="Opus_128"');

    const wsources = buildWsourcesXml('C:\\Temp\\wav & in', [
      { relativeWavPath: 'track_0.wav', conversionName: 'Opus_128' },
    ]);
    expect(wsources).toContain('Root="C:\\Temp\\wav &amp; in"');
    expect(wsources).toContain('Conversion="Opus_128"');
  });

  it('parses and repacks .BNK SoundBanks with larger payloads while preserving HIRC', () => {
    const wem1 = buildWwisePcmWem(makePcmWav(2400, 330));
    const wem2 = buildWwisePcmWem(makePcmWav(2400, 660));
    const hirc = Buffer.from('CUSTOM_HIRC_EVENTS_123456', 'ascii');
    const origBnk = makeSyntheticBnk(
      999001,
      [
        { id: 100100, wem: wem1 },
        { id: 200200, wem: wem2 },
      ],
      hirc
    );

    const parsed = parseBnkBuffer(origBnk);
    expect(parsed.entries).toHaveLength(2);

    const biggerWem = buildWwisePcmWem(makePcmWav(7200, 880));
    const repacked = repackBnkBuffer(origBnk, new Map([[100100, biggerWem]]));
    expect(repacked.replacedCount).toBe(1);

    const reparsed = parseBnkBuffer(repacked.buffer);
    expect(reparsed.entries[0].size).toBe(biggerWem.length);
    expect(reparsed.entries[1].size).toBe(wem2.length);
    expect(reparsed.entries[1].offset % 16).toBe(0);
    expect(reparsed.chunks.find((c) => c.tag === 'HIRC')?.data.equals(hirc)).toBe(true);
  });

  it('round-trips .PCK (AKPK) with embedded .BNK, unpacks via vgmstream-cli + ffmpeg, auto-matches IDs, and repacks', async () => {
    const tools = getResolvedTools();
    const wemStream = buildWwisePcmWem(makePcmWav(4800, 440));
    const wemInBank = buildWwisePcmWem(makePcmWav(4800, 550));
    const embeddedBnk = makeSyntheticBnk(555001, [{ id: 888001, wem: wemInBank }]);

    const pckPath = path.join(tmpDir, 'ac_test_sounds.pck');
    fs.writeFileSync(
      pckPath,
      makeSyntheticPck(
        [{ id: 555001, langId: 0, data: embeddedBnk }],
        [{ id: 777001, langId: 1, data: wemStream }]
      )
    );

    const mgr = new ArchiveManager({ tempRoot: path.join(tmpDir, 'mgr'), tools });
    const openRes = await mgr.openPaths([pckPath]);
    expect(openRes.archives).toHaveLength(1);
    const arch = openRes.archives[0];
    expect(arch.type).toBe('pck');
    expect(arch.embeddedBanksCount).toBe(1);
    expect(arch.entries).toHaveLength(2);
    expect(arch.languages).toEqual(expect.arrayContaining(['sfx', 'english(us)']));

    const unpackRes = await mgr.unpackEntries({
      archiveId: arch.id,
      entryUids: arch.entries.map((e) => e.uid),
      outputDir: path.join(tmpDir, 'unpacked'),
      format: 'ogg',
      createArchiveSubfolder: true,
      writeManifest: true,
    });
    expect(unpackRes.succeeded).toBe(2);
    expect(unpackRes.failed).toHaveLength(0);
    expect(fs.existsSync(unpackRes.manifestPath!)).toBe(true);

    const replacementWav = path.join(tmpDir, '777001~ReplacementVoice.wav');
    fs.writeFileSync(replacementWav, makePcmWav(9600, 880));
    const dropRes = await mgr.openPaths([replacementWav]);
    expect(dropRes.matchedReplacements).toHaveLength(1);
    expect(dropRes.matchedReplacements[0].entryUid).toContain('777001');

    const fakeForge = path.join(tmpDir, 'DataPC_ACV.forge');
    fs.writeFileSync(fakeForge, Buffer.alloc(16));
    const forgeRes = await mgr.openPaths([fakeForge]);
    expect(forgeRes.unmatchedFiles[0].reason).toContain('.forge');

    const repackedPath = path.join(tmpDir, 'ac_test_repacked.pck');
    const packRes = await mgr.packArchive({
      archiveId: arch.id,
      outputPath: repackedPath,
      encodeProfile: 'builtin-pcm',
      wwiseExecutablePath: null,
      createBackup: false,
      replacements: arch.entries.map((e) => ({ entryUid: e.uid, sourcePath: replacementWav })),
    });
    expect(packRes.replacedCount).toBe(2);

    const verified = parsePckFile(repackedPath);
    expect(verified.wems[0].size).toBeGreaterThan(wemStream.length);
    expect(verified.banks[0].mediaEntries[0].size).toBeGreaterThan(wemInBank.length);
  });
});
