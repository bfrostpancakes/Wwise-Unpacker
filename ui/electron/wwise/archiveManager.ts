import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AcousticProfile,
  AnalyzeEntriesRequest,
  AnalyzeEntriesResult,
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
import { getResolvedTools, HashDictStatusInfo, ResolvedTools } from './toolPaths';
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
import { HashDictionary } from './fnvHash';
import { BankHircGraph } from './hircParser';
import { buildWwiseGraphIndex } from './wwiseGraph';
import {
  computeAcousticProfileFromWav,
  getAnalysisCachePath,
  loadAnalysisCache,
  saveAnalysisCache,
} from './audioProfiler';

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
  private dictionary = new HashDictionary();
  private userHashDictPaths: string[] = [];

  constructor(options?: {
    tempRoot?: string;
    tools?: ResolvedTools;
    userHashDictPaths?: string[];
  }) {
    this.tempRoot = options?.tempRoot ?? path.join(os.tmpdir(), 'wwise-audio-studio');
    this.tools = options?.tools ?? getResolvedTools();
    fs.mkdirSync(this.tempRoot, { recursive: true });
    this.setUserHashDictionaries(options?.userHashDictPaths ?? []);
  }

  private reloadDictionaries(): void {
    this.dictionary.clear();
    if (this.tools.defaultWwnames && fs.existsSync(this.tools.defaultWwnames)) {
      this.dictionary.addWordlistFile(this.tools.defaultWwnames, false);
    }
    for (const p of this.userHashDictPaths) {
      if (fs.existsSync(p)) {
        this.dictionary.addWordlistFile(p, true);
      }
    }
  }

  getHashDictionaryStatus(): HashDictStatusInfo {
    return {
      entryCount: this.dictionary.size,
      userPaths: [...this.userHashDictPaths],
    };
  }

  getLoadedArchives(): LoadedArchive[] {
    return Array.from(this.states.values()).map((s) => s.archive);
  }

  setUserHashDictionaries(paths: string[]): LoadedArchive[] {
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const p of paths) {
      if (!p || typeof p !== 'string') continue;
      const key = p.toLowerCase();
      if (!seen.has(key) && fs.existsSync(p)) {
        seen.add(key);
        deduped.push(p);
      }
    }
    this.userHashDictPaths = deduped;
    this.reloadDictionaries();
    return this.refreshAllArchiveContexts();
  }

  addUserHashDictionary(filePath: string): LoadedArchive[] {
    if (!filePath || !fs.existsSync(filePath)) return this.getLoadedArchives();
    const key = filePath.toLowerCase();
    if (!this.userHashDictPaths.some((p) => p.toLowerCase() === key)) {
      this.userHashDictPaths = [...this.userHashDictPaths, filePath];
    }
    this.reloadDictionaries();
    return this.refreshAllArchiveContexts();
  }

  removeUserHashDictionary(filePath: string): LoadedArchive[] {
    const key = filePath.toLowerCase();
    this.userHashDictPaths = this.userHashDictPaths.filter((p) => p.toLowerCase() !== key);
    this.reloadDictionaries();
    return this.refreshAllArchiveContexts();
  }

  /**
   * Cross-bank & cross-archive Wwise HIRC/STID + FNV-1 resolution pass.
   * Mutates `entry.wwiseContext` on all loaded archives in-place without reloading audio bytes.
   */
  refreshAllArchiveContexts(): LoadedArchive[] {
    const allGraphs: BankHircGraph[] = [];
    const allStid = new Map<number, string>();
    const allEmbeddedCounts = new Map<number, number>();
    const allBankVersions = new Map<number, number>();

    for (const state of this.states.values()) {
      for (const g of state.hircGraphs) allGraphs.push(g);
      for (const [k, v] of state.stidNames.entries()) allStid.set(k, v);
      for (const [k, v] of state.bankEmbeddedCounts.entries()) allEmbeddedCounts.set(k, v);
      for (const [k, v] of state.bankVersions.entries()) allBankVersions.set(k, v);
    }

    const index = buildWwiseGraphIndex({
      graphs: allGraphs,
      stidNames: allStid,
      bankEmbeddedCounts: allEmbeddedCounts,
      bankVersions: allBankVersions,
      dictionary: this.dictionary,
    });

    for (const state of this.states.values()) {
      for (const entry of state.archive.entries) {
        entry.wwiseContext = index.resolveForEntry({
          wemId: entry.id,
          parentBankId: entry.parentBankId,
        });
      }
    }

    return this.getLoadedArchives();
  }

  removeArchive(archiveId: string): void {
    this.states.delete(archiveId);
    if (this.states.size > 0) {
      this.refreshAllArchiveContexts();
    }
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
    const loadedDictionaries: string[] = [];
    const existingArchiveIds = new Set(this.states.keys());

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

      if (ext === '.txt') {
        const added = this.dictionary.addWordlistFile(filePath, true);
        if (added > 0) {
          if (!this.userHashDictPaths.some((p) => p.toLowerCase() === filePath.toLowerCase())) {
            this.userHashDictPaths = [...this.userHashDictPaths, filePath];
          }
          loadedDictionaries.push(filePath);
        } else {
          unmatchedFiles.push({
            path: filePath,
            name,
            reason: 'Text file did not contain any valid Wwise name entries.',
          });
        }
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
          reason: `Unsupported file "${ext || '(none)'}". Drop .pck, .bnk, .wem, wwnames.txt, or audio files.`,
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

    let updatedArchives: LoadedArchive[] | undefined;
    if (archives.length > 0 || loadedDictionaries.length > 0) {
      const allRefreshed = this.refreshAllArchiveContexts();
      const newlyOpenedIds = new Set(archives.map((a) => a.id));
      const refreshedExisting = allRefreshed.filter(
        (a) => existingArchiveIds.has(a.id) && !newlyOpenedIds.has(a.id)
      );
      if (refreshedExisting.length > 0) {
        updatedArchives = refreshedExisting;
      }
    }

    return {
      archives,
      updatedArchives,
      loadedDictionaries: loadedDictionaries.length > 0 ? loadedDictionaries : undefined,
      matchedReplacements,
      unmatchedFiles,
    };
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

  /**
   * On-demand acoustic profiler for a filtered subset of tracks.
   * Reuses cached analysis JSON and cached preview WAV files whenever present,
   * decoding remaining entries concurrently and persisting results to disk.
   */
  async analyzeEntries(
    req: AnalyzeEntriesRequest,
    onProgress?: (evt: JobProgressEvent) => void
  ): Promise<AnalyzeEntriesResult> {
    const state = this.states.get(req.archiveId);
    if (!state) throw new Error('Archive is not loaded.');

    const uidSet = new Set(req.entryUids);
    const targets = state.archive.entries.filter((e) => uidSet.has(e.uid));
    const archiveStat = fs.existsSync(state.archive.path) ? fs.statSync(state.archive.path) : null;
    const versionTag = archiveStat ? `_${archiveStat.size}_${Math.trunc(archiveStat.mtimeMs)}` : '';
    const cachePath = archiveStat
      ? getAnalysisCachePath(this.tempRoot, req.archiveId, archiveStat.size, archiveStat.mtimeMs)
      : null;

    const diskCache: Record<string, AcousticProfile> = cachePath
      ? loadAnalysisCache(cachePath)
      : {};
    const profiles: Record<string, AcousticProfile> = {};
    const toDecode: AudioEntry[] = [];
    let cachedCount = 0;

    for (const entry of targets) {
      const existing = entry.acousticProfile ?? diskCache[entry.uid];
      if (existing) {
        entry.acousticProfile = existing;
        profiles[entry.uid] = existing;
        cachedCount++;
      } else {
        toDecode.push(entry);
      }
    }

    if (toDecode.length === 0) {
      return {
        archiveId: req.archiveId,
        profiles,
        analyzedCount: 0,
        cachedCount,
        failedCount: 0,
      };
    }

    const jobId = `analyze_${Date.now()}`;
    const total = toDecode.length;
    let completed = 0;
    let analyzedCount = 0;
    let failedCount = 0;

    const previewDir = path.join(this.tempRoot, 'preview', req.archiveId);
    const tempWorkDir = path.join(this.tempRoot, 'analyze_tmp', jobId);
    fs.mkdirSync(tempWorkDir, { recursive: true });

    try {
      await runWithConcurrency(toDecode, defaultWorkerConcurrency(), async (entry) => {
        const src = state.sources.get(entry.uid);
        if (!src) {
          failedCount++;
          completed++;
          return;
        }
        const safeUid = sanitizeFileSegment(entry.uid);
        const cachedPreviewWav = path.join(previewDir, `${safeUid}${versionTag}.wav`);
        const tmpWav = path.join(tempWorkDir, `${safeUid}.wav`);
        let createdTemp = false;

        try {
          let wavBuf: Buffer;
          if (fs.existsSync(cachedPreviewWav) && fs.statSync(cachedPreviewWav).size > 44) {
            wavBuf = fs.readFileSync(cachedPreviewWav);
          } else {
            const wemBytes = this.readEntryBytes(state.archive.path, src);
            await decodeWemBytes(wemBytes, entry.codec, 'wav', tmpWav, this.tools, tempWorkDir);
            createdTemp = true;
            wavBuf = fs.readFileSync(tmpWav);
          }
          const profile = computeAcousticProfileFromWav(wavBuf);
          entry.acousticProfile = profile;
          profiles[entry.uid] = profile;
          diskCache[entry.uid] = profile;
          analyzedCount++;
        } catch {
          failedCount++;
        } finally {
          if (createdTemp) {
            try {
              if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
            } catch {
              // ignore
            }
          }
          completed++;
          if (completed % 4 === 0 || completed === total) {
            onProgress?.({
              jobId,
              phase: 'analyze',
              completed,
              total,
              currentItem: `${entry.id}.wem`,
              message: `Analyzing audio (${completed}/${total})...`,
              done: completed === total,
            });
          }
        }
      });
    } finally {
      try {
        fs.rmSync(tempWorkDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      if (cachePath && analyzedCount > 0) {
        saveAnalysisCache(cachePath, diskCache);
      }
    }

    return {
      archiveId: req.archiveId,
      profiles,
      analyzedCount,
      cachedCount,
      failedCount,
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
            wwiseContext: entry.wwiseContext ?? null,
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

      const warnings = [...encoded.warnings, ...rebuilt.warnings];
      if (rebuilt.modifiedBankIds.length > 0) {
        const modBankSet = new Set(rebuilt.modifiedBankIds);
        const referencingArchives = new Set<string>();
        for (const [otherId, otherState] of this.states.entries()) {
          if (otherId === req.archiveId) continue;
          for (const g of otherState.hircGraphs) {
            if (g.bankVersion > 0 && g.bankVersion <= 89) {
              for (const snd of g.sounds) {
                if (!snd.sourceRefs) continue;
                for (const ref of snd.sourceRefs) {
                  if (ref.streamType === 0 && modBankSet.has(ref.fileId)) {
                    referencingArchives.add(otherState.archive.name);
                  }
                }
              }
            }
          }
        }
        if (referencingArchives.size > 0) {
          warnings.push(
            `Modified embedded SoundBank(s) are also referenced via cross-archive HIRC offsets from: ${Array.from(
              referencingArchives
            ).join(', ')}. Sounds triggered from those archives may require matching original byte layout.`
          );
        }
      }

      return {
        outputPath: req.outputPath,
        backupPath,
        replacedCount: rebuilt.replacedCount,
        totalSize: rebuilt.totalSize,
        encoderUsed: encoded.encoderUsed,
        warnings,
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


