import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterAll } from 'vitest';
import {
  buildWwisePcmWem,
  inspectWemBuffer,
  isIeeeFloatWavHeader,
  isWwiseStreamBuffer,
  sanitizeFloatWavBuffer,
} from './wemInspector';
import { parseBnkBuffer, repackBnkBuffer } from './bnkContainer';
import { parsePckFile } from './pckContainer';
import { repackPckFile } from './pckRepacker';
import { buildConversionSettingsWwu, buildWsourcesXml } from './wwiseCliEncoder';
import { getResolvedTools, getToolStatus } from './toolPaths';
import { ArchiveManager } from './archiveManager';
import { fnv1Hash32, HashDictionary, parseWwnamesText } from './fnvHash';
import { parseHircChunk, parseStidChunk } from './hircParser';
import { computeAcousticProfileFromWav } from './audioProfiler';
import {
  createAudioFileResponse,
  parseByteRange,
  resolveAudioProtocolPath,
} from '../audioProtocol';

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

function makeFakeVorbisWem(bodySize: number): Buffer {
  const buf = Buffer.alloc(94 + bodySize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(66, 16);
  buf.writeUInt16LE(0xffff, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(48000, 24);
  buf.writeUInt32LE(12000, 28);
  buf.write('data', 86, 'ascii');
  buf.writeUInt32LE(bodySize, 90);
  buf.fill(0xab, 94);
  return buf;
}

function makeV88HircSound(
  objId: number,
  pluginId: number,
  st: number,
  srcId: number,
  fileId: number,
  uOff: number,
  uSz: number
): Buffer {
  const pay = Buffer.alloc((st === 1 ? 17 : 25) + 10);
  pay.writeUInt32LE(pluginId, 0);
  pay.writeUInt32LE(st, 4);
  pay.writeUInt32LE(srcId, 8);
  pay.writeUInt32LE(fileId, 12);
  if (st !== 1) {
    pay.writeUInt32LE(uOff, 16);
    pay.writeUInt32LE(uSz, 20);
  }
  const out = Buffer.alloc(9 + pay.length);
  out.writeUInt8(0x02, 0);
  out.writeUInt32LE(4 + pay.length, 1);
  out.writeUInt32LE(objId, 5);
  pay.copy(out, 9);
  return out;
}

function makeV88Bnk(
  bankId: number,
  tracks: Array<{ id: number; wem: Buffer }>,
  hircFn: (dataStart: number, offs: number[]) => Buffer[]
): Buffer {
  const bkhd = Buffer.alloc(16);
  bkhd.write('BKHD', 0, 'ascii');
  bkhd.writeUInt32LE(8, 4);
  bkhd.writeUInt32LE(88, 8);
  bkhd.writeUInt32LE(bankId, 12);
  const parts: Buffer[] = [bkhd];
  const offs: number[] = [];
  let dataStart = 0;

  if (tracks.length > 0) {
    const didxBody = Buffer.alloc(tracks.length * 12);
    const dataParts: Buffer[] = [];
    let off = 0;
    tracks.forEach((t, i) => {
      if (i > 0 && off % 16 !== 0) {
        const pad = 16 - (off % 16);
        dataParts.push(Buffer.alloc(pad));
        off += pad;
      }
      offs.push(off);
      didxBody.writeUInt32LE(t.id, i * 12);
      didxBody.writeUInt32LE(off, i * 12 + 4);
      didxBody.writeUInt32LE(t.wem.length, i * 12 + 8);
      dataParts.push(t.wem);
      off += t.wem.length;
    });
    const didxHdr = Buffer.alloc(8);
    didxHdr.write('DIDX', 0, 'ascii');
    didxHdr.writeUInt32LE(didxBody.length, 4);
    const dataBody = Buffer.concat(dataParts);
    const dataHdr = Buffer.alloc(8);
    dataHdr.write('DATA', 0, 'ascii');
    dataHdr.writeUInt32LE(dataBody.length, 4);
    dataStart = bkhd.length + 8 + didxBody.length + 8;
    parts.push(didxHdr, didxBody, dataHdr, dataBody);
  }

  const hircObjs = hircFn(dataStart, offs);
  const cnt = Buffer.alloc(4);
  cnt.writeUInt32LE(hircObjs.length, 0);
  const hircBody = Buffer.concat([cnt, ...hircObjs]);
  const hircHdr = Buffer.alloc(8);
  hircHdr.write('HIRC', 0, 'ascii');
  hircHdr.writeUInt32LE(hircBody.length, 4);
  parts.push(hircHdr, hircBody);
  return Buffer.concat(parts);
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

  it('distinguishes Wwise streams saved as .wav from standard WAV / WAVE_FORMAT_EXTENSIBLE files', () => {
    const stdPcm = makePcmWav(480, 440, 48000);
    expect(isWwiseStreamBuffer(stdPcm, '.wav').isWwise).toBe(false);

    const wwisePcmAsWav = buildWwisePcmWem(stdPcm);
    const detPcm = isWwiseStreamBuffer(wwisePcmAsWav, '.wav');
    expect(detPcm.isWwise).toBe(true);
    expect(detPcm.reason).toBe('wwise-pcm-0xfffe');

    // Wwise 0x0002 IMA ADPCM saved with .wav extension (fmtSize = 24, blockAlign = 36 * ch)
    const wwiseIma = Buffer.alloc(44 + 8 + 72);
    wwiseIma.write('RIFF', 0, 'ascii');
    wwiseIma.writeUInt32LE(wwiseIma.length - 8, 4);
    wwiseIma.write('WAVE', 8, 'ascii');
    wwiseIma.write('fmt ', 12, 'ascii');
    wwiseIma.writeUInt32LE(24, 16);
    wwiseIma.writeUInt16LE(0x0002, 20);
    wwiseIma.writeUInt16LE(2, 22);
    wwiseIma.writeUInt32LE(48000, 24);
    wwiseIma.writeUInt32LE(48000, 28);
    wwiseIma.writeUInt16LE(72, 32);
    wwiseIma.writeUInt16LE(4, 34);
    wwiseIma.writeUInt16LE(6, 36);
    wwiseIma.write('data', 44, 'ascii');
    wwiseIma.writeUInt32LE(72, 48);
    const detIma = isWwiseStreamBuffer(wwiseIma, '.wav');
    expect(detIma.isWwise).toBe(true);
    expect(detIma.reason).toBe('wwise-adpcm-0x0002');

    // Standard Microsoft ADPCM (0x0002, fmtSize = 50, cbSize = 32, blockAlign = 512)
    const msAdpcm = Buffer.alloc(12 + 8 + 50 + 8 + 16);
    msAdpcm.write('RIFF', 0, 'ascii');
    msAdpcm.writeUInt32LE(msAdpcm.length - 8, 4);
    msAdpcm.write('WAVE', 8, 'ascii');
    msAdpcm.write('fmt ', 12, 'ascii');
    msAdpcm.writeUInt32LE(50, 16);
    msAdpcm.writeUInt16LE(0x0002, 20);
    msAdpcm.writeUInt16LE(2, 22);
    msAdpcm.writeUInt32LE(44100, 24);
    msAdpcm.writeUInt32LE(44100, 28);
    msAdpcm.writeUInt16LE(512, 32);
    msAdpcm.writeUInt16LE(4, 34);
    msAdpcm.writeUInt16LE(32, 36);
    msAdpcm.write('data', 70, 'ascii');
    msAdpcm.writeUInt32LE(16, 74);
    expect(isWwiseStreamBuffer(msAdpcm, '.wav').isWwise).toBe(false);

    // Standard WAVE_FORMAT_EXTENSIBLE (0xFFFE, fmtSize = 40, cbSize = 22, MS GUID tail)
    const stdExt = Buffer.alloc(12 + 8 + 40 + 8 + 16);
    stdExt.write('RIFF', 0, 'ascii');
    stdExt.writeUInt32LE(stdExt.length - 8, 4);
    stdExt.write('WAVE', 8, 'ascii');
    stdExt.write('fmt ', 12, 'ascii');
    stdExt.writeUInt32LE(40, 16);
    stdExt.writeUInt16LE(0xfffe, 20);
    stdExt.writeUInt16LE(2, 22);
    stdExt.writeUInt32LE(48000, 24);
    stdExt.writeUInt32LE(48000 * 6, 28);
    stdExt.writeUInt16LE(6, 32);
    stdExt.writeUInt16LE(24, 34);
    stdExt.writeUInt16LE(22, 36);
    stdExt.writeUInt16LE(24, 38);
    stdExt.writeUInt32LE(0x03, 40);
    stdExt.writeUInt32LE(1, 44);
    Buffer.from([0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71]).copy(
      stdExt,
      48
    );
    stdExt.write('data', 60, 'ascii');
    stdExt.writeUInt32LE(16, 64);
    expect(isWwiseStreamBuffer(stdExt, '.wav').isWwise).toBe(false);
  });

  it('sanitizes out-of-range and NaN IEEE float WAVs and normalizes dropped .wav previews', async () => {
    const tools = getResolvedTools();
    const numSamples = 2400;
    const sampleRate = 48000;
    const dataSize = numSamples * 4;
    const floatWav = Buffer.alloc(44 + dataSize);
    floatWav.write('RIFF', 0, 'ascii');
    floatWav.writeUInt32LE(36 + dataSize, 4);
    floatWav.write('WAVE', 8, 'ascii');
    floatWav.write('fmt ', 12, 'ascii');
    floatWav.writeUInt32LE(16, 16);
    floatWav.writeUInt16LE(3, 20); // IEEE Float
    floatWav.writeUInt16LE(1, 22);
    floatWav.writeUInt32LE(sampleRate, 24);
    floatWav.writeUInt32LE(sampleRate * 4, 28);
    floatWav.writeUInt16LE(4, 32);
    floatWav.writeUInt16LE(32, 34);
    floatWav.write('data', 36, 'ascii');
    floatWav.writeUInt32LE(dataSize, 40);
    for (let i = 0; i < numSamples; i++) {
      const v = i === 10 ? Number.NaN : Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 12000;
      floatWav.writeFloatLE(v, 44 + i * 4);
    }

    expect(isIeeeFloatWavHeader(floatWav)).toBe(true);
    const sanitized = sanitizeFloatWavBuffer(floatWav);
    expect(sanitized).not.toBeNull();
    expect(sanitized!.readFloatLE(44 + 10 * 4)).toBe(0);
    let maxSanitized = 0;
    for (let i = 0; i < numSamples; i++) {
      maxSanitized = Math.max(maxSanitized, Math.abs(sanitized!.readFloatLE(44 + i * 4)));
    }
    expect(maxSanitized).toBeGreaterThan(0.95);
    expect(maxSanitized).toBeLessThanOrEqual(1.0);

    const mgr = new ArchiveManager({ tempRoot: path.join(tmpDir, 'preview_mgr'), tools });
    const hotFloatPath = path.join(tmpDir, 'hot_float_100%.wav');
    fs.writeFileSync(hotFloatPath, floatWav);
    const prev1 = await mgr.previewEntry('dummy', 'dummy', hotFloatPath);
    expect(prev1.codec).toBe('wav');
    expect(prev1.filePath).not.toBe(hotFloatPath);
    const prev1Buf = fs.readFileSync(prev1.filePath);
    const prev1Info = inspectWemBuffer(prev1Buf, prev1Buf.length);
    expect(prev1Info.isValid).toBe(true);
    expect(prev1Info.formatTag).toBe(1);
    expect(prev1Info.bitsPerSample).toBe(16);
    expect(Math.abs(prev1Buf.readInt16LE(44))).toBeLessThan(1000);

    const wwiseNamedWavPath = path.join(tmpDir, 'wwise_pcm_named.wav');
    fs.writeFileSync(wwiseNamedWavPath, buildWwisePcmWem(makePcmWav(2400, 660, 48000)));
    const prev2 = await mgr.previewEntry('dummy', 'dummy', wwiseNamedWavPath);
    const prev2Buf = fs.readFileSync(prev2.filePath);
    const prev2Info = inspectWemBuffer(prev2Buf, prev2Buf.length);
    expect(prev2Info.isValid).toBe(true);
    expect(prev2Info.formatTag).toBe(1);
    expect(prev2Info.bitsPerSample).toBe(16);

    fs.writeFileSync(wwiseNamedWavPath, buildWwisePcmWem(makePcmWav(4800, 660, 48000)));
    const prev3 = await mgr.previewEntry('dummy', 'dummy', wwiseNamedWavPath);
    expect(prev3.filePath).not.toBe(prev2.filePath);
  });

  it('serves wwise-audio:// responses with valid 200, 206 byte ranges, 416 errors, and % paths', async () => {
    const samplePath = path.join(tmpDir, 'track 100% test.wav');
    const payload = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'ascii');
    fs.writeFileSync(samplePath, payload);

    const url = `wwise-audio://play?path=${encodeURIComponent(samplePath)}&t=123`;
    expect(resolveAudioProtocolPath(url)).toBe(samplePath);

    expect(parseByteRange('bytes=0-9', payload.length)).toEqual({ start: 0, end: 9 });
    expect(parseByteRange('bytes=10-', payload.length)).toEqual({
      start: 10,
      end: payload.length - 1,
    });
    expect(parseByteRange('bytes=-5', payload.length)).toEqual({
      start: payload.length - 5,
      end: payload.length - 1,
    });
    expect(parseByteRange('bytes=999-', payload.length)).toBe('unsatisfiable');

    const fullRes = createAudioFileResponse(samplePath, null);
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get('content-length')).toBe(String(payload.length));
    expect(Buffer.from(await fullRes.arrayBuffer()).equals(payload)).toBe(true);

    const partRes = createAudioFileResponse(samplePath, 'bytes=10-19');
    expect(partRes.status).toBe(206);
    expect(partRes.headers.get('content-range')).toBe(`bytes 10-19/${payload.length}`);
    expect(partRes.headers.get('content-length')).toBe('10');
    expect(Buffer.from(await partRes.arrayBuffer()).toString('ascii')).toBe('ABCDEFGHIJ');

    const badRangeRes = createAudioFileResponse(samplePath, 'bytes=500-600');
    expect(badRangeRes.status).toBe(416);
  });

  it('computes Wwise 32-bit FNV-1 hashes and parses wwiser wwnames.txt dictionaries', () => {
    expect(fnv1Hash32('init')).toBe(1355168291);
    expect(fnv1Hash32('INIT')).toBe(1355168291);

    const parsed = parseWwnamesText(
      [
        '# comment line',
        '// another comment',
        '',
        'Play_Wpn_Flintlock_Fire  # inline note',
        '1355168291: Init',
        'Master Audio Bus',
      ].join('\n')
    );
    expect(parsed.get(fnv1Hash32('Play_Wpn_Flintlock_Fire'))).toBe('Play_Wpn_Flintlock_Fire');
    expect(parsed.get(1355168291)).toBe('Init');
    expect(parsed.get(fnv1Hash32('Master Audio Bus'))).toBe('Master Audio Bus');

    const dict = new HashDictionary();
    dict.addEntries(parsed);
    expect(dict.lookup(fnv1Hash32('play_wpn_flintlock_fire'))).toBe('Play_Wpn_Flintlock_Fire');
  });

  it('profiles impulsive transients vs sustained loops and hydrates analysis cache on reload', async () => {
    const sampleRate = 48000;
    const shotSamples = sampleRate;
    const shotWav = makePcmWav(shotSamples, 440, sampleRate);
    for (let i = 0; i < shotSamples; i++) {
      const env = i < 1200 ? 1.0 : Math.exp(-(i - 1200) / 1400);
      const val = Math.round(((i % 7) - 3) * 10000 * env);
      shotWav.writeInt16LE(Math.max(-32767, Math.min(32767, val)), 44 + i * 2);
    }
    const shotProf = computeAcousticProfileFromWav(shotWav);
    expect(shotProf.crestDb).toBeGreaterThanOrEqual(12.5);
    expect(shotProf.attackRatio).toBeGreaterThan(0.5);
    expect(shotProf.tag).toBe('shot-impact');

    const loopWav = makePcmWav(sampleRate * 5, 220, sampleRate);
    const loopProf = computeAcousticProfileFromWav(loopWav);
    expect(loopProf.crestDb).toBeLessThan(5);
    expect(loopProf.attackRatio).toBeLessThan(0.1);
    expect(loopProf.tag).toBe('loop-ambience');

    const shotWemPath = path.join(tmpDir, '654321_shot.wem');
    fs.writeFileSync(shotWemPath, buildWwisePcmWem(shotWav));
    const cacheRoot = path.join(tmpDir, 'prof_mgr');
    const tools = getResolvedTools();
    const mgr1 = new ArchiveManager({ tempRoot: cacheRoot, tools });
    const open1 = await mgr1.openPaths([shotWemPath]);
    const arch1 = open1.archives[0];

    const res1 = await mgr1.analyzeEntries({
      archiveId: arch1.id,
      entryUids: arch1.entries.map((e) => e.uid),
    });
    expect(res1.analyzedCount).toBe(1);
    expect(res1.profiles[arch1.entries[0].uid].tag).toBe('shot-impact');

    const mgr2 = new ArchiveManager({ tempRoot: cacheRoot, tools });
    const open2 = await mgr2.openPaths([shotWemPath]);
    expect(open2.archives[0].entries[0].acousticProfile?.tag).toBe('shot-impact');
  });

  it('parses STID + HIRC graphs (v89 & v134), preserves chunks on repack, and cross-links PCK WEMs', async () => {
    const buildStid = (bankId: number, name: string): Buffer => {
      const nameBuf = Buffer.from(name, 'utf8');
      const out = Buffer.alloc(8 + 5 + nameBuf.length);
      out.writeUInt32LE(1, 0);
      out.writeUInt32LE(1, 4);
      out.writeUInt32LE(bankId, 8);
      out.writeUInt8(nameBuf.length, 12);
      nameBuf.copy(out, 13);
      return out;
    };

    const hircObj = (type: number, id: number, payload: Buffer): Buffer => {
      const out = Buffer.alloc(9 + payload.length);
      out.writeUInt8(type, 0);
      out.writeUInt32LE(4 + payload.length, 1);
      out.writeUInt32LE(id, 5);
      payload.copy(out, 9);
      return out;
    };

    const buildHirc = (legacyV89: boolean, evId: number, actId: number, cntrId: number, busId: number, wems: number[]) => {
      const objs: Buffer[] = [];
      const sndIds = wems.map((_, i) => 2000 + i);
      wems.forEach((srcId, i) => {
        const src = legacyV89 ? Buffer.alloc(25) : Buffer.alloc(14);
        src.writeUInt32LE(0x00010001, 0);
        if (legacyV89) {
          src.writeUInt32LE(0, 4);
          src.writeUInt32LE(srcId, 8);
          src.writeUInt32LE(srcId, 12);
        } else {
          src.writeUInt8(0, 4);
          src.writeUInt32LE(srcId, 5);
        }
        const nb = Buffer.alloc(legacyV89 ? 10 : 11);
        nb.writeUInt32LE(cntrId, legacyV89 ? 6 : 7);
        objs.push(hircObj(0x02, sndIds[i], Buffer.concat([src, nb])));
      });

      const cBase = Buffer.alloc(legacyV89 ? 10 : 11);
      cBase.writeUInt32LE(busId, legacyV89 ? 2 : 3);
      const kids = Buffer.alloc(4 + sndIds.length * 4);
      kids.writeUInt32LE(sndIds.length, 0);
      sndIds.forEach((id, i) => kids.writeUInt32LE(id, 4 + i * 4));
      objs.push(hircObj(0x05, cntrId, Buffer.concat([cBase, kids])));

      const act = Buffer.alloc(7);
      act.writeUInt16LE(0x0403, 0);
      act.writeUInt32LE(cntrId, 2);
      objs.push(hircObj(0x03, actId, act));

      const ev = Buffer.alloc(legacyV89 ? 8 : 5);
      if (legacyV89) {
        ev.writeUInt32LE(1, 0);
        ev.writeUInt32LE(actId, 4);
      } else {
        ev.writeUInt8(1, 0);
        ev.writeUInt32LE(actId, 1);
      }
      objs.push(hircObj(0x04, evId, ev));

      const cnt = Buffer.alloc(4);
      cnt.writeUInt32LE(objs.length, 0);
      return Buffer.concat([cnt, ...objs]);
    };

    const evId = fnv1Hash32('Play_Flintlock_Shot');
    const busId = fnv1Hash32('SFX');
    const stidBuf = buildStid(444001, 'Weapon_Flintlock');
    expect(parseStidChunk(stidBuf, true).get(444001)).toBe('Weapon_Flintlock');

    const v89 = parseHircChunk(buildHirc(true, evId, 3001, 4200, busId, [910001, 910002]), true, 89, 444001);
    expect(v89.sounds).toHaveLength(2);
    expect(v89.containers[0].kind).toBe('random-seq');
    expect(v89.events[0].actionIds).toEqual([3001]);
    expect(parseHircChunk(Buffer.from([99, 0, 0, 0, 255, 255]), true, 134, 1).sounds).toEqual([]);

    const wemA = buildWwisePcmWem(makePcmWav(2400, 440));
    const wemB = buildWwisePcmWem(makePcmWav(2400, 660));
    const hircV134 = buildHirc(false, evId, 3002, 5200, busId, [920001, 920002]);
    const stidHdr = Buffer.alloc(8);
    stidHdr.write('STID', 0, 'ascii');
    stidHdr.writeUInt32LE(stidBuf.length, 4);
    const bnkBuf = Buffer.concat([
      makeSyntheticBnk(444001, [{ id: 920001, wem: wemA }], hircV134),
      stidHdr,
      stidBuf,
    ]);

    const repacked = repackBnkBuffer(bnkBuf, new Map([[920001, wemB]]));
    const reparsed = parseBnkBuffer(repacked.buffer);
    expect(reparsed.chunks.find((c) => c.tag === 'HIRC')?.data.equals(hircV134)).toBe(true);
    expect(reparsed.chunks.find((c) => c.tag === 'STID')?.data.equals(stidBuf)).toBe(true);

    const pckPath = path.join(tmpDir, 'ctx_weapons.pck');
    fs.writeFileSync(
      pckPath,
      makeSyntheticPck(
        [{ id: 444001, langId: 0, data: bnkBuf }],
        [{ id: 920002, langId: 0, data: wemB }]
      )
    );
    const mgr = new ArchiveManager({ tempRoot: path.join(tmpDir, 'ctx_mgr'), tools: getResolvedTools() });
    const opened = await mgr.openPaths([pckPath]);
    const loose = opened.archives[0].entries.find((e) => e.id === 920002)!;
    expect(loose.wwiseContext?.bankName).toBe('Weapon_Flintlock');
    expect(loose.wwiseContext?.parentContainerId).toBe(5200);
    expect(loose.wwiseContext?.parentContainerType).toBe('random-seq');
    expect(loose.wwiseContext?.siblingCount).toBe(2);
    expect(loose.wwiseContext?.eventIds).toEqual([evId]);
    expect(loose.wwiseContext?.busName).toBe('SFX');

    const dictPath = path.join(tmpDir, 'game_wwnames.txt');
    fs.writeFileSync(dictPath, 'Play_Flintlock_Shot\n', 'utf8');
    const refreshed = mgr.addUserHashDictionary(dictPath);
    expect(refreshed[0].entries.find((e) => e.id === 920002)?.wwiseContext?.eventNames).toEqual([
      'Play_Flintlock_Shot',
    ]);
  });

  it('writes 16-byte JUNK-aligned PCM WEMs and patches Wwise v88 HIRC (st=0, st=1, st=2 prefetch)', () => {
    const pcmWem = buildWwisePcmWem(makePcmWav(4800, 440, 48000));
    expect(pcmWem.toString('ascii', 44, 48)).toBe('JUNK');
    expect(pcmWem.readUInt32LE(48)).toBe(4);
    expect(pcmWem.toString('ascii', 56, 60)).toBe('data');

    const vorb1 = makeFakeVorbisWem(200);
    const vorb2 = makeFakeVorbisWem(300);
    const fullPrefetchVorb = makeFakeVorbisWem(4000);
    const prefetchSnippet = Buffer.from(fullPrefetchVorb.subarray(0, 500));
    const pureStreamVorb = makeFakeVorbisWem(2000);

    const mediaBank = makeV88Bnk(
      381370003,
      [
        { id: 1001, wem: vorb1 },
        { id: 1002, wem: vorb2 },
        { id: 2001, wem: prefetchSnippet },
      ],
      (ds, offs) => [
        makeV88HircSound(5001, 0x00040001, 0, 1001, 381370003, ds + offs[0], vorb1.length),
        makeV88HircSound(5002, 0x00040001, 0, 1002, 381370003, ds + offs[1], vorb2.length),
        makeV88HircSound(5003, 0x00040001, 2, 2001, 2001, 0, prefetchSnippet.length),
      ]
    );
    const eventBank = makeV88Bnk(202584599, [], () => [
      makeV88HircSound(6001, 0x00040001, 1, 3001, 3001, 0, 0),
    ]);

    const pckPath = path.join(tmpDir, 'acu_v88_test.pck');
    const outPath = path.join(tmpDir, 'acu_v88_repacked.pck');
    fs.writeFileSync(
      pckPath,
      makeSyntheticPck(
        [
          { id: 381370003, langId: 0, data: mediaBank },
          { id: 202584599, langId: 0, data: eventBank },
        ],
        [
          { id: 2001, langId: 0, data: fullPrefetchVorb },
          { id: 3001, langId: 0, data: pureStreamVorb },
        ]
      )
    );

    const newPcm1 = buildWwisePcmWem(makePcmWav(12000, 440, 48000));
    const newPcmPrefetch = buildWwisePcmWem(makePcmWav(24000, 660, 48000));
    const newPcmStream = buildWwisePcmWem(makePcmWav(16000, 880, 48000));

    const res = repackPckFile({
      sourcePath: pckPath,
      outputPath: outPath,
      wemReplacementsByIndex: new Map([
        [0, newPcmPrefetch],
        [1, newPcmStream],
      ]),
      embeddedBankWemReplacements: new Map([[0, new Map([[1001, newPcm1]])]]),
    });

    expect(res.prefetchSyncedCount).toBe(1);
    expect(res.hircPatchedObjects).toBeGreaterThanOrEqual(4);
    expect(res.warnings).toHaveLength(0);

    const outBuf = fs.readFileSync(outPath);
    const reparsed = parsePckFile(outPath);
    const b0Buf = outBuf.subarray(
      reparsed.banks[0].byteOffset,
      reparsed.banks[0].byteOffset + reparsed.banks[0].size
    );
    const b1Buf = outBuf.subarray(
      reparsed.banks[1].byteOffset,
      reparsed.banks[1].byteOffset + reparsed.banks[1].size
    );
    const b0 = parseBnkBuffer(b0Buf);
    const b1 = parseBnkBuffer(b1Buf);

    const d1001 = b0.entries.find((e) => e.id === 1001)!;
    const d1002 = b0.entries.find((e) => e.id === 1002)!;
    const d2001 = b0.entries.find((e) => e.id === 2001)!;
    expect(d1001.size).toBe(newPcm1.length);
    expect(d2001.size).toBeGreaterThanOrEqual(8192);
    expect(d2001.size).toBeLessThan(newPcmPrefetch.length);
    expect(
      b0Buf
        .subarray(d2001.dataAbsoluteOffset, d2001.dataAbsoluteOffset + d2001.size)
        .equals(newPcmPrefetch.subarray(0, d2001.size))
    ).toBe(true);

    const readObj = (h: Buffer, idx: number) => {
      let p = 4;
      for (let i = 0; i < idx; i++) p += 5 + h.readUInt32LE(p + 1);
      return h.subarray(p + 9, p + 5 + h.readUInt32LE(p + 1));
    };
    const h0 = b0.chunks.find((c) => c.tag === 'HIRC')!.data;
    const s1001 = readObj(h0, 0);
    const s1002 = readObj(h0, 1);
    const s2001 = readObj(h0, 2);
    expect(s1001.readUInt32LE(0)).toBe(0x00010001);
    expect(s1001.readUInt32LE(16)).toBe(d1001.dataAbsoluteOffset);
    expect(s1001.readUInt32LE(20)).toBe(d1001.size);
    expect(s1002.readUInt32LE(0)).toBe(0x00040001);
    expect(s1002.readUInt32LE(16)).toBe(d1002.dataAbsoluteOffset);
    expect(s1002.readUInt32LE(20)).toBe(d1002.size);
    expect(s2001.readUInt32LE(0)).toBe(0x00010001);
    expect(s2001.readUInt32LE(16)).toBe(0);
    expect(s2001.readUInt32LE(20)).toBe(d2001.size);

    const h1 = b1.chunks.find((c) => c.tag === 'HIRC')!.data;
    expect(readObj(h1, 0).readUInt32LE(0)).toBe(0x00010001);
  });
});
