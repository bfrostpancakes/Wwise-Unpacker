import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ExportFormat, WemCodec } from '../../shared/types';
import { ResolvedTools } from './toolPaths';
import {
  isIeeeFloatWavHeader,
  isWwiseStreamBuffer,
  sanitizeFloatWavBuffer,
} from './wemInspector';

function execFileAsync(
  command: string,
  args: string[],
  cwd?: string
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { cwd, windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (stderr || stdout || err.message || '').trim();
          reject(new Error(`${path.basename(command)} failed: ${detail.slice(0, 400)}`));
          return;
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

export async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));

  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });

  await Promise.all(runners);
  return results;
}

export function defaultWorkerConcurrency(): number {
  return Math.max(2, Math.min(8, os.cpus().length));
}

async function decodeVorbisViaWw2Ogg(
  wemPath: string,
  oggOutPath: string,
  tools: ResolvedTools
): Promise<void> {
  await execFileAsync(tools.ww2ogg, [
    wemPath,
    '-o',
    oggOutPath,
    '--pcb',
    tools.ww2oggCodebooks,
  ]);
  if (fs.existsSync(tools.revorb)) {
    await execFileAsync(tools.revorb, [oggOutPath]);
  }
}

async function decodeViaVgmstream(
  wemPath: string,
  wavOutPath: string,
  tools: ResolvedTools
): Promise<void> {
  await execFileAsync(
    tools.vgmstreamCli,
    ['-i', '-o', wavOutPath, wemPath],
    path.dirname(tools.vgmstreamCli)
  );
}

export async function transcodeAudioWithFfmpeg(
  inputPath: string,
  outputPath: string,
  format: 'wav' | 'ogg' | 'mp3',
  tools: ResolvedTools
): Promise<void> {
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', inputPath];
  if (format === 'wav') {
    args.push('-acodec', 'pcm_s16le', outputPath);
  } else if (format === 'ogg') {
    args.push('-acodec', 'libvorbis', '-q:a', '6', outputPath);
  } else {
    args.push('-acodec', 'libmp3lame', '-q:a', '0', outputPath);
  }
  await execFileAsync(tools.ffmpeg, args);
}

/**
 * Decodes raw WEM bytes into the requested format (wem, wav, ogg, mp3).
 * Uses ww2ogg + revorb for lossless Vorbis->OGG when possible, and vgmstream-cli
 * for Wwise Opus, PTADPCM, ADPCM, PCM, AAC, and fallback Vorbis streams.
 */
export async function decodeWemBytes(
  wemBytes: Buffer,
  codec: WemCodec,
  format: ExportFormat,
  outputPath: string,
  tools: ResolvedTools,
  tempDir: string
): Promise<void> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  if (format === 'wem') {
    fs.writeFileSync(outputPath, wemBytes);
    return;
  }

  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  const tmpWem = path.join(tempDir, `${stamp}.wem`);
  const tmpWav = path.join(tempDir, `${stamp}.wav`);
  const tmpOgg = path.join(tempDir, `${stamp}.ogg`);

  fs.mkdirSync(tempDir, { recursive: true });
  fs.writeFileSync(tmpWem, wemBytes);

  try {
    const hasVgmstream = fs.existsSync(tools.vgmstreamCli);
    const hasWw2Ogg = fs.existsSync(tools.ww2ogg) && fs.existsSync(tools.ww2oggCodebooks);

    // Fast lossless path: Wwise Vorbis -> OGG directly via ww2ogg + revorb
    if (codec === 'vorbis' && format === 'ogg' && hasWw2Ogg) {
      try {
        await decodeVorbisViaWw2Ogg(tmpWem, outputPath, tools);
        if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0) {
          return;
        }
      } catch {
        // Fall through to vgmstream-cli if custom codebooks/packets fail ww2ogg
      }
    }

    // Universal path: vgmstream-cli handles Vorbis, WEM Opus, PTADPCM, ADPCM, PCM, AAC
    if (hasVgmstream) {
      if (format === 'wav') {
        await decodeViaVgmstream(tmpWem, outputPath, tools);
        return;
      }
      await decodeViaVgmstream(tmpWem, tmpWav, tools);
      await transcodeAudioWithFfmpeg(tmpWav, outputPath, format, tools);
      return;
    }

    // Fallback when vgmstream-cli is missing
    if (codec === 'vorbis' && hasWw2Ogg) {
      await decodeVorbisViaWw2Ogg(tmpWem, tmpOgg, tools);
      if (format === 'ogg') {
        fs.copyFileSync(tmpOgg, outputPath);
      } else {
        await transcodeAudioWithFfmpeg(tmpOgg, outputPath, format, tools);
      }
      return;
    }

    // Last resort: try FFmpeg directly (works for PCM WAV)
    await transcodeAudioWithFfmpeg(tmpWem, outputPath, format, tools);
  } finally {
    for (const f of [tmpWem, tmpWav, tmpOgg]) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

function readHeaderPrefix(filePath: string, maxBytes = 8192): Buffer {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const len = Math.min(maxBytes, stat.size);
    if (len <= 0) return Buffer.alloc(0);
    const buf = Buffer.alloc(len);
    const read = fs.readSync(fd, buf, 0, len, 0);
    return read === len ? buf : buf.subarray(0, read);
  } finally {
    fs.closeSync(fd);
  }
}

export interface NormalizeWavOptions {
  sampleRate?: number;
  maxChannels?: number;
}

async function runFfmpegNormalizeToPcmWav(
  inputPath: string,
  outputWavPath: string,
  tools: ResolvedTools,
  options?: NormalizeWavOptions
): Promise<void> {
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    inputPath,
    '-vn',
    '-map_metadata',
    '-1',
    '-fflags',
    '+bitexact',
  ];

  if (options?.maxChannels === 2) {
    args.push('-af', 'aformat=channel_layouts=mono|stereo');
  } else if (options?.maxChannels === 1) {
    args.push('-ac', '1');
  }

  args.push('-acodec', 'pcm_s16le');
  if (options?.sampleRate) {
    args.push('-ar', String(options.sampleRate));
  }
  args.push('-f', 'wav', outputWavPath);

  await execFileAsync(tools.ffmpeg, args);
}

/**
 * Decodes and normalizes any replacement audio file (.wav, .wem, .ogg, .mp3, .flac, etc.)
 * into a clean, metadata-free 16-bit little-endian PCM WAV file.
 *
 * Handles:
 * - Wwise streams saved with a `.wav` extension (e.g., Wwise IMA ADPCM 0x0002, Vorbis 0xFFFF,
 *   Wwise 0xFFFE PCM, PTADPCM, Opus) via vgmstream-cli instead of letting Chromium/FFmpeg
 *   misinterpret overloaded format tags as static noise.
 * - Unnormalized or non-finite 32-bit/64-bit IEEE float WAVs (peaks > 1.0, NaN/Inf).
 * - Non-standard WAV encodings, trailing metadata chunks, and multichannel downmixing.
 */
export async function normalizeAudioFileToPcmWav(
  inputPath: string,
  outputWavPath: string,
  tools: ResolvedTools,
  tempDir: string,
  options?: NormalizeWavOptions
): Promise<void> {
  fs.mkdirSync(path.dirname(outputWavPath), { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });

  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  const cleanupFiles: string[] = [];

  try {
    const ext = path.extname(inputPath).toLowerCase();
    const header = readHeaderPrefix(inputPath, 8192);
    const wwiseCheck = isWwiseStreamBuffer(header, ext);

    if (wwiseCheck.isWwise) {
      const rawDecodedWav = path.join(tempDir, `${stamp}_wwise.wav`);
      cleanupFiles.push(rawDecodedWav);

      await decodeWemBytes(
        fs.readFileSync(inputPath),
        wwiseCheck.info.codec,
        'wav',
        rawDecodedWav,
        tools,
        tempDir
      );

      if (options?.sampleRate || options?.maxChannels) {
        await runFfmpegNormalizeToPcmWav(rawDecodedWav, outputWavPath, tools, options);
      } else {
        fs.copyFileSync(rawDecodedWav, outputWavPath);
      }
      return;
    }

    let sourceForFfmpeg = inputPath;
    if (isIeeeFloatWavHeader(header)) {
      const sanitized = sanitizeFloatWavBuffer(fs.readFileSync(inputPath));
      if (sanitized) {
        const sanitizedWav = path.join(tempDir, `${stamp}_sanitized.wav`);
        cleanupFiles.push(sanitizedWav);
        fs.writeFileSync(sanitizedWav, sanitized);
        sourceForFfmpeg = sanitizedWav;
      }
    }

    try {
      await runFfmpegNormalizeToPcmWav(sourceForFfmpeg, outputWavPath, tools, options);
      return;
    } catch (ffmpegErr) {
      // Fallback to vgmstream-cli for proprietary game-audio WAV/stream codecs unsupported by FFmpeg
      if (fs.existsSync(tools.vgmstreamCli)) {
        const vgmWav = path.join(tempDir, `${stamp}_vgm.wav`);
        cleanupFiles.push(vgmWav);
        try {
          await decodeViaVgmstream(inputPath, vgmWav, tools);
          if (options?.sampleRate || options?.maxChannels) {
            await runFfmpegNormalizeToPcmWav(vgmWav, outputWavPath, tools, options);
          } else {
            fs.copyFileSync(vgmWav, outputWavPath);
          }
          return;
        } catch {
          // Surface the original FFmpeg error if vgmstream also cannot decode it
        }
      }
      throw ffmpegErr;
    }
  } finally {
    for (const f of cleanupFiles) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        // ignore cleanup error
      }
    }
  }
}
