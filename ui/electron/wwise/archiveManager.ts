import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AudioEntry,
  JobProgressEvent,
  LoadedArchive,
  OpenFilesResult,
  PackRequest,
  PackResult,
  PreviewResult,
  StandaloneConvertRequest,
  StandaloneConvertResult,
  UnpackRequest,
  UnpackResult,
} from '../../shared/types';
import { getResolvedTools, ResolvedTools } from './toolPaths';
import { repackBnkBuffer } from './bnkContainer';
import { extractRangeFromFile } from './pckContainer';
import { repackPckFile } from './pckRepacker';
import {
  decodeWemBytes,
  defaultWorkerConcurrency,
  normalizeAudioFileToPcmWav,
  runWithConcurrency,
} from './audioDecoder';
import { encodeBatchToWem } from './wwiseCliEncoder';
import {
  extractIdFromFileName,
  InternalEntrySource,
  loadContainerFile,
  LoadedArchiveState,
} from './archiveLoader';

const AUDIO_EXTS = new Set(['.wav', '.ogg', '.mp3', '.flac', '.m4a', '.aac', '.opus', '.wem']);

function sanitizeFileSegment(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 120);
}

function expandInputPaths(inputPaths: string[]): string[] {
  const results: string[] = [];
  const walk = (p: string, depth: number) => {
    if (depth > 4 || !fs.existsSync(p)) return;
    const stat = fs.statSync(p);
    if (stat.isFile()) results.push(p);
    else if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
        walk(path.join(p, entry.name), depth + 1);
      }
    }
  };
  for (const p of inputPaths) walk(p, 0);
  return results;
}

export class ArchiveManager {
  private states = new Map<string, LoadedArchiveState>();
  private tempRoot: string;
  private tools: ResolvedTools;

  constructor(options?: { tempRoot?: string; tools?: ResolvedTools }) {
    this.tempRoot = options?.tempRoot ?? path.join(os.tmpdir(), 'wwise-audio-studio');
    this.tools = options?.tools ?? getResolvedTools();
    fs.mkdirSync(this.tempRoot, { recursive: true });
  }

  removeArchive(archiveId: string): void {
    this.states.delete(archiveId);
  }

  private readEntryBytes(archivePath: string, src: InternalEntrySource): Buffer {
    if (src.kind === 'raw-file' && src.rawFilePath) {
      return fs.readFileSync(src.rawFilePath);
    }
    if (src.kind === 'standalone-wem') {
      return fs.readFileSync(archivePath);
    }
    return extractRangeFromFile(archivePath, src.byteOffset, src.size);
  }

  async openPaths(rawPaths: string[]): Promise<OpenFilesResult> {
    const expanded = expandInputPaths(rawPaths);
    const archives: LoadedArchive[] = [];
    const matchedReplacements: OpenFilesResult['matchedReplacements'] = [];
    const unmatchedFiles: OpenFilesResult['unmatchedFiles'] = [];

    const existingIdLookup = new Map<number, AudioEntry[]>();
    const indexArchive = (arch: LoadedArchive) => {
      for (const e of arch.entries) {
        const list = existingIdLookup.get(e.id) ?? [];
        list.push(e);
        existingIdLookup.set(e.id, list);
      }
    };
    for (const s of this.states.values()) indexArchive(s.archive);

    const audioCandidates: string[] = [];
    for (const filePath of expanded) {
      const ext = path.extname(filePath).toLowerCase();
      const name = path.basename(filePath);

      if (ext === '.forge') {
        unmatchedFiles.push({
          path: filePath,
          name,
          reason:
            'Ubisoft .forge archive detected. Extract .pck/.bnk files (or browse SoundData\\PC\\*.pck) before dropping here.',
        });
        continue;
      }

      if (ext === '.pck' || ext === '.bnk') {
        try {
          const loaded = await loadContainerFile(filePath, this.tools, this.tempRoot);
          this.states.set(loaded.archive.id, loaded);
          archives.push(loaded.archive);
          indexArchive(loaded.archive);
        } catch (err) {
          unmatchedFiles.push({
            path: filePath,
            name,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      } else if (AUDIO_EXTS.has(ext)) {
        audioCandidates.push(filePath);
      } else {
        unmatchedFiles.push({
          path: filePath,
          name,
          reason: `Unsupported file "${ext || '(none)'}". Drop .pck, .bnk, .wem, or audio files.`,
        });
      }
    }

    for (const filePath of audioCandidates) {
      const ext = path.extname(filePath).toLowerCase();
      const name = path.basename(filePath);
      const id = extractIdFromFileName(name);

      if (id !== null && existingIdLookup.has(id)) {
        const stat = fs.statSync(filePath);
        for (const entry of existingIdLookup.get(id)!) {
          matchedReplacements.push({
            entryUid: entry.uid,
            archiveId: entry.archiveId,
            sourcePath: filePath,
            sourceName: name,
            sourceSize: stat.size,
          });
        }
        continue;
      }

      if (ext === '.wem') {
        try {
          const loaded = await loadContainerFile(filePath, this.tools, this.tempRoot);
          this.states.set(loaded.archive.id, loaded);
          archives.push(loaded.archive);
          indexArchive(loaded.archive);
        } catch (err) {
          unmatchedFiles.push({
            path: filePath,
            name,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      } else {
        unmatchedFiles.push({
          path: filePath,
          name,
          reason:
            this.states.size === 0
              ? 'Load a .pck or .bnk first, or switch to the "Audio -> WEM Converter" tab.'
              : 'Filename does not start with a loaded Wwise ID. Drag directly onto a specific track row to replace it.',
        });
      }
    }

    return { archives, matchedReplacements, unmatchedFiles };
  }

  async previewEntry(
    archiveId: string,
    entryUid: string,
    overridePath: string | null = null
  ): Promise<PreviewResult> {
    if (overridePath && fs.existsSync(overridePath)) {
      const stat = fs.statSync(overridePath);
      const cacheKey = crypto
        .createHash('sha1')
        .update(`${overridePath}|${stat.size}|${stat.mtimeMs}|preview_v1`)
        .digest('hex')
        .slice(0, 16);
      const cacheDir = path.join(this.tempRoot, 'preview', 'overrides');
      const outWav = path.join(cacheDir, `override_${cacheKey}.wav`);

      if (!fs.existsSync(outWav) || fs.statSync(outWav).size === 0) {
        fs.mkdirSync(cacheDir, { recursive: true });
        const tmpOut = path.join(
          cacheDir,
          `override_${cacheKey}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.tmp.wav`
        );
        try {
          await normalizeAudioFileToPcmWav(
            overridePath,
            tmpOut,
            this.tools,
            path.join(this.tempRoot, 'tmp'),
            { maxChannels: 2 }
          );
          fs.renameSync(tmpOut, outWav);
        } catch (err) {
          try {
            if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
          } catch {
            // ignore
          }
          throw err;
        }
      }

      return {
        url: `wwise-audio://play?path=${encodeURIComponent(outWav)}&t=${Date.now()}`,
        filePath: outWav,
        codec: 'wav',
      };
    }

    const state = this.states.get(archiveId);
    if (!state) throw new Error('Archive is not loaded.');
    const entry = state.archive.entries.find((e) => e.uid === entryUid);
    const src = state.sources.get(entryUid);
    if (!entry || !src) throw new Error('Audio track not found in archive.');

    const cacheDir = path.join(this.tempRoot, 'preview', archiveId);
    const safeUid = sanitizeFileSegment(entryUid);
    const preferredFormat =
      entry.codec === 'vorbis' && !fs.existsSync(this.tools.vgmstreamCli) ? 'ogg' : 'wav';
    const archiveStat = fs.existsSync(state.archive.path) ? fs.statSync(state.archive.path) : null;
    const versionTag = archiveStat ? `_${archiveStat.size}_${Math.trunc(archiveStat.mtimeMs)}` : '';
    const outPath = path.join(cacheDir, `${safeUid}${versionTag}.${preferredFormat}`);

    if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
      const wemBytes = this.readEntryBytes(state.archive.path, src);
      await decodeWemBytes(
        wemBytes,
        entry.codec,
        preferredFormat,
        outPath,
        this.tools,
        path.join(this.tempRoot, 'tmp')
      );
    }

    return {
      url: `wwise-audio://play?path=${encodeURIComponent(outPath)}&t=${Date.now()}`,
      filePath: outPath,
      codec: preferredFormat,
    };
  }

  async unpackEntries(
    req: UnpackRequest,
    onProgress?: (evt: JobProgressEvent) => void
  ): Promise<UnpackResult> {
    const state = this.states.get(req.archiveId);
    if (!state) throw new Error('Archive is not loaded.');

    const uidSet = new Set(req.entryUids);
    const selected = state.archive.entries.filter((e) => uidSet.has(e.uid));
    const baseName = sanitizeFileSegment(
      path.basename(state.archive.name, path.extname(state.archive.name))
    );
    const targetDir = req.createArchiveSubfolder
      ? path.join(req.outputDir, baseName)
      : req.outputDir;
    fs.mkdirSync(targetDir, { recursive: true });

    const jobId = `unpack_${Date.now()}`;
    const total = selected.length;
    let completed = 0;
    let succeeded = 0;
    const failed: UnpackResult['failed'] = [];
    const usedNames = new Set<string>();
    const manifestEntries: Array<Record<string, unknown>> = [];

    const makeOutPath = (entry: AudioEntry): string => {
      const langSub =
        entry.language && entry.language !== 'Standalone' && entry.language !== 'SoundBank'
          ? sanitizeFileSegment(entry.language)
          : '';
      const dir = langSub ? path.join(targetDir, langSub) : targetDir;
      const cuePart = entry.cueName ? `~${sanitizeFileSegment(entry.cueName)}` : '';
      const stem = `${entry.id}${cuePart}`;
      let candidate = path.join(dir, `${stem}.${req.format}`);
      let dup = 2;
      while (usedNames.has(candidate.toLowerCase())) {
        candidate = path.join(dir, `${stem}_${dup++}.${req.format}`);
      }
      usedNames.add(candidate.toLowerCase());
      return candidate;
    };

    const tempWorkDir = path.join(this.tempRoot, 'unpack_tmp', jobId);
    try {
      await runWithConcurrency(selected, defaultWorkerConcurrency(), async (entry) => {
        const src = state.sources.get(entry.uid);
        if (!src) {
          failed.push({ entryUid: entry.uid, id: entry.id, error: 'Missing source mapping' });
          completed++;
          return;
        }
        const outPath = makeOutPath(entry);
        try {
          const wemBytes = this.readEntryBytes(state.archive.path, src);
          await decodeWemBytes(wemBytes, entry.codec, req.format, outPath, this.tools, tempWorkDir);
          succeeded++;
          manifestEntries.push({
            id: entry.id,
            idHex: entry.idHex,
            uid: entry.uid,
            kind: entry.kind,
            parentBankId: entry.parentBankId ?? null,
            language: entry.language,
            codec: entry.codec,
            cueName: entry.cueName,
            relativeFile: path.relative(targetDir, outPath),
          });
        } catch (err) {
          failed.push({
            entryUid: entry.uid,
            id: entry.id,
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          completed++;
          onProgress?.({
            jobId,
            phase: 'unpack',
            completed,
            total,
            currentItem: `${entry.id}.${req.format}`,
            message: `Unpacking ${completed}/${total}...`,
            done: completed === total,
          });
        }
      });
    } finally {
      try {
        fs.rmSync(tempWorkDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }

    let manifestPath: string | undefined;
    if (req.writeManifest) {
      manifestPath = path.join(targetDir, 'wwise-manifest.json');
      fs.writeFileSync(
        manifestPath,
        JSON.stringify(
          {
            sourceArchive: state.archive.path,
            archiveType: state.archive.type,
            endian: state.archive.endian,
            exportedFormat: req.format,
            exportedAt: new Date().toISOString(),
            entries: manifestEntries,
          },
          null,
          2
        ),
        'utf8'
      );
    }

    return { outputDir: targetDir, succeeded, failed, manifestPath };
  }

  async packArchive(
    req: PackRequest,
    onProgress?: (evt: JobProgressEvent) => void
  ): Promise<PackResult> {
    const state = this.states.get(req.archiveId);
    if (!state) throw new Error('Archive is not loaded.');
    if (!state.archive.canRepack) {
      throw new Error('This archive cannot be repacked (requires AKPK .pck or BKHD .bnk).');
    }

    const jobId = `pack_${Date.now()}`;
    const workDir = path.join(this.tempRoot, 'pack_tmp', jobId);
    fs.mkdirSync(workDir, { recursive: true });

    try {
      onProgress?.({
        jobId,
        phase: 'encode',
        completed: 0,
        total: Math.max(1, req.replacements.length),
        currentItem: 'Encoding replacement audio to .WEM...',
        message: `Encoding ${req.replacements.length} replacement track(s)...`,
        done: false,
      });

      const encoded = await encodeBatchToWem(
        req.replacements.map((r) => ({ key: r.entryUid, inputPath: r.sourcePath })),
        req.encodeProfile,
        req.wwiseExecutablePath,
        this.tools,
        workDir
      );

      let backupPath: string | undefined;
      if (req.createBackup && fs.existsSync(req.outputPath)) {
        const candidate = `${req.outputPath}.bak`;
        if (!fs.existsSync(candidate)) {
          fs.copyFileSync(req.outputPath, candidate);
          backupPath = candidate;
        }
      }

      fs.mkdirSync(path.dirname(req.outputPath), { recursive: true });

      if (state.archive.type === 'bnk') {
        const byMediaId = new Map<number, Buffer>();
        for (const [uid, wemBuf] of encoded.buffers.entries()) {
          const src = state.sources.get(uid);
          if (src) byMediaId.set(src.mediaId, wemBuf);
        }
        const rebuilt = repackBnkBuffer(fs.readFileSync(state.archive.path), byMediaId);
        fs.writeFileSync(req.outputPath, rebuilt.buffer);
        onProgress?.({
          jobId,
          phase: 'pack',
          completed: 1,
          total: 1,
          currentItem: path.basename(req.outputPath),
          message: 'Repacked .BNK successfully.',
          done: true,
        });
        return {
          outputPath: req.outputPath,
          backupPath,
          replacedCount: rebuilt.replacedCount,
          totalSize: rebuilt.buffer.length,
          encoderUsed: encoded.encoderUsed,
          warnings: encoded.warnings,
        };
      }

      const wemByIndex = new Map<number, Buffer>();
      const extByIndex = new Map<number, Buffer>();
      const bankMediaMap = new Map<number, Map<number, Buffer>>();

      for (const [uid, wemBuf] of encoded.buffers.entries()) {
        const src = state.sources.get(uid);
        if (!src) continue;
        if (src.kind === 'pck-wem' && src.pckIndex !== undefined) {
          wemByIndex.set(src.pckIndex, wemBuf);
        } else if (src.kind === 'pck-ext-wem' && src.pckIndex !== undefined) {
          extByIndex.set(src.pckIndex, wemBuf);
        } else if (src.kind === 'pck-bnk-wem' && src.bankIndex !== undefined) {
          const m = bankMediaMap.get(src.bankIndex) ?? new Map<number, Buffer>();
          m.set(src.mediaId, wemBuf);
          bankMediaMap.set(src.bankIndex, m);
        }
      }

      const rebuilt = repackPckFile({
        sourcePath: state.archive.path,
        outputPath: req.outputPath,
        wemReplacementsByIndex: wemByIndex,
        extWemReplacementsByIndex: extByIndex,
        embeddedBankWemReplacements: bankMediaMap,
        onProgress: (doneCount, totalCount, label) => {
          onProgress?.({
            jobId,
            phase: 'pack',
            completed: doneCount,
            total: totalCount,
            currentItem: label,
            message: `Writing .PCK (${doneCount}/${totalCount})...`,
            done: doneCount === totalCount,
          });
        },
      });

      return {
        outputPath: req.outputPath,
        backupPath,
        replacedCount: rebuilt.replacedCount,
        totalSize: rebuilt.totalSize,
        encoderUsed: encoded.encoderUsed,
        warnings: encoded.warnings,
      };
    } finally {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }

  async convertStandaloneToWem(
    req: StandaloneConvertRequest,
    onProgress?: (evt: JobProgressEvent) => void
  ): Promise<StandaloneConvertResult> {
    const jobId = `conv_${Date.now()}`;
    const workDir = path.join(this.tempRoot, 'conv_tmp', jobId);
    fs.mkdirSync(req.outputDir, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });

    try {
      onProgress?.({
        jobId,
        phase: 'encode',
        completed: 0,
        total: req.inputPaths.length,
        currentItem: 'Encoding batch to .WEM...',
        message: `Encoding ${req.inputPaths.length} file(s) to .WEM...`,
        done: false,
      });

      const encoded = await encodeBatchToWem(
        req.inputPaths.map((p, idx) => ({ key: String(idx), inputPath: p })),
        req.encodeProfile,
        req.wwiseExecutablePath,
        this.tools,
        workDir
      );

      const converted: StandaloneConvertResult['converted'] = [];
      const failed: StandaloneConvertResult['failed'] = [];

      req.inputPaths.forEach((inputPath, idx) => {
        const buf = encoded.buffers.get(String(idx));
        if (!buf) {
          failed.push({ inputPath, error: 'Encoder did not produce output.' });
          return;
        }
        const stem = path.basename(inputPath, path.extname(inputPath));
        const outPath = path.join(req.outputDir, `${stem}.wem`);
        fs.writeFileSync(outPath, buf);
        converted.push({ inputPath, outputPath: outPath, size: buf.length });
      });

      onProgress?.({
        jobId,
        phase: 'encode',
        completed: req.inputPaths.length,
        total: req.inputPaths.length,
        currentItem: 'Done',
        message: `Converted ${converted.length} file(s) to .WEM.`,
        done: true,
      });

      return {
        outputDir: req.outputDir,
        converted,
        failed,
        encoderUsed: encoded.encoderUsed,
      };
    } finally {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
}


