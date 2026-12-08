import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ResolvedTools } from './toolPaths';
import { inspectWemBuffer, WemHeaderInfo } from './wemInspector';

export interface ScannedRawWave {
  filePath: string;
  fileName: string;
  index: number;
  size: number;
  wemInfo: WemHeaderInfo;
}

/**
 * Non-interactive QuickBMS + wavescan.bms fallback (-K auto-rename, -Y auto-yes)
 * for non-standard/raw game archives that do not use standard AKPK or BKHD headers.
 */
export async function scanArchiveWithQuickBms(
  archivePath: string,
  outputDir: string,
  tools: ResolvedTools
): Promise<ScannedRawWave[]> {
  fs.mkdirSync(outputDir, { recursive: true });

  await new Promise<void>((resolve, reject) => {
    execFile(
      tools.quickbms,
      ['-K', '-Y', '-Q', tools.wavescanBms, archivePath, outputDir],
      { cwd: tools.toolsDir, windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          reject(
            new Error(
              `quickbms scan failed: ${(stderr || stdout || err.message).trim().slice(0, 400)}`
            )
          );
          return;
        }
        resolve();
      }
    );
  });

  const files = fs
    .readdirSync(outputDir)
    .filter((f) => f.toLowerCase().endsWith('.wav'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  return files.map((fileName, idx) => {
    const fullPath = path.join(outputDir, fileName);
    const stat = fs.statSync(fullPath);
    const fd = fs.openSync(fullPath, 'r');
    let wemInfo: WemHeaderInfo;
    try {
      const probe = Buffer.alloc(Math.min(4096, stat.size));
      fs.readSync(fd, probe, 0, probe.length, 0);
      wemInfo = inspectWemBuffer(probe, stat.size);
    } finally {
      fs.closeSync(fd);
    }
    return {
      filePath: fullPath,
      fileName,
      index: idx,
      size: stat.size,
      wemInfo,
    };
  });
}
