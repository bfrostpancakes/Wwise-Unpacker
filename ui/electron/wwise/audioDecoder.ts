import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ExportFormat, WemCodec } from '../../shared/types';
import { ResolvedTools } from './toolPaths';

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
