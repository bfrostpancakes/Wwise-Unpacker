import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Upload, AlertTriangle } from 'lucide-react';
import {
  AudioEntry,
  EncodeProfileId,
  ExportFormat,
  JobProgressEvent,
  LoadedArchive,
  ToolStatus,
} from '../shared/types';
import { TopBar } from './components/TopBar';
import { ArchiveActionBar } from './components/ArchiveActionBar';
import { ArchiveSidebar } from './components/ArchiveSidebar';
import { TrackTable } from './components/TrackTable';
import { AudioPlayerBar } from './components/AudioPlayerBar';
import { SettingsModal } from './components/SettingsModal';
import { PackModal } from './components/PackModal';
import { OverwriteConfirmModal } from './components/OverwriteConfirmModal';
import { WemConverterView } from './components/WemConverterView';
import { HeroDropzone } from './components/HeroDropzone';
import { ToastMessage, ToastStack } from './components/ToastStack';
import {
  createPendingReplacement,
  enqueueOverwriteItems,
  isFileDragEvent,
  OverwriteBatchState,
  OverwriteDecision,
  PendingReplacement,
  resolveOverwriteDecision,
} from './replacementFlow';

function mergeArchivesPreservingReplacements(
  current: LoadedArchive[],
  incoming: LoadedArchive[]
): LoadedArchive[] {
  if (incoming.length === 0) return current;
  const map = new Map(current.map((a) => [a.id, a]));
  for (const nextArch of incoming) {
    const prevArch = map.get(nextArch.id);
    if (!prevArch) {
      map.set(nextArch.id, nextArch);
      continue;
    }
    const prevByUid = new Map(prevArch.entries.map((e) => [e.uid, e]));
    map.set(nextArch.id, {
      ...nextArch,
      entries: nextArch.entries.map((e) => {
        const old = prevByUid.get(e.uid);
        if (!old || !old.replacementPath) return e;
        return {
          ...e,
          replacementPath: old.replacementPath,
          replacementName: old.replacementName,
          replacementSize: old.replacementSize,
        };
      }),
    });
  }
  return Array.from(map.values());
}

export default function App() {
  const [tab, setTab] = useState<'archives' | 'converter'>('archives');
  const [toolStatus, setToolStatus] = useState<ToolStatus | null>(null);
  const [archives, setArchives] = useState<LoadedArchive[]>([]);
  const [activeArchiveId, setActiveArchiveId] = useState<string | null>(null);
  const [selectedUids, setSelectedUids] = useState<Set<string>>(new Set());
  const [exportFormat, setExportFormat] = useState<ExportFormat>('ogg');

  const [activeEntryUid, setActiveEntryUid] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewSource, setPreviewSource] = useState<'original' | 'replacement'>('original');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [progress, setProgress] = useState<JobProgressEvent | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showPackModal, setShowPackModal] = useState(false);
  const [overwriteBatch, setOverwriteBatch] = useState<OverwriteBatchState | null>(null);
  const [globalDragging, setGlobalDragging] = useState(false);
  const [rowDragActive, setRowDragActive] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [visibleEntryCount, setVisibleEntryCount] = useState(0);
  const visibleEntryUidsRef = useRef<string[]>([]);
  const dragDepthRef = useRef(0);
  const archivesRef = useRef<LoadedArchive[]>(archives);
  archivesRef.current = archives;
  const previewReqIdRef = useRef(0);
  const previewDebounceTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (previewDebounceTimerRef.current !== null) {
        window.clearTimeout(previewDebounceTimerRef.current);
      }
    };
  }, []);

  const resetDragState = useCallback(() => {
    dragDepthRef.current = 0;
    setGlobalDragging(false);
    setRowDragActive(false);
  }, []);

  const pushToast = useCallback(
    (kind: ToastMessage['kind'], text: string, openPath?: string) => {
      const id = Date.now() + Math.random();
      setToasts((prev) => [...prev.slice(-3), { id, kind, text, openPath }]);
      setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 9000);
    },
    []
  );

  useEffect(() => {
    window.wwiseApi.getToolStatus().then(setToolStatus).catch(() => {});
    return window.wwiseApi.onProgress((evt) => setProgress(evt.done ? null : evt));
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') resetDragState();
    };
    window.addEventListener('drop', resetDragState, true);
    window.addEventListener('dragend', resetDragState, true);
    window.addEventListener('blur', resetDragState);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('drop', resetDragState, true);
      window.removeEventListener('dragend', resetDragState, true);
      window.removeEventListener('blur', resetDragState);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [resetDragState]);

  const activeArchive = useMemo(
    () => archives.find((a) => a.id === activeArchiveId) ?? null,
    [archives, activeArchiveId]
  );

  const activeEntry = useMemo(() => {
    if (!activeEntryUid) return null;
    for (const a of archives) {
      const found = a.entries.find((e) => e.uid === activeEntryUid);
      if (found) return found;
    }
    return null;
  }, [archives, activeEntryUid]);

  const modifiedInActive = useMemo(
    () => (activeArchive ? activeArchive.entries.filter((e) => e.replacementPath) : []),
    [activeArchive]
  );

  const ingestPaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      try {
        const res = await window.wwiseApi.openPaths(paths);
        let mergedArchives = archivesRef.current;

        const incoming = [...res.archives, ...(res.updatedArchives ?? [])];
        if (incoming.length > 0) {
          mergedArchives = mergeArchivesPreservingReplacements(archivesRef.current, incoming);
          archivesRef.current = mergedArchives;
          setArchives(mergedArchives);
          if (res.archives.length > 0) {
            setActiveArchiveId(res.archives[res.archives.length - 1].id);
            setTab('archives');
            const count = res.archives.reduce((s, a) => s + a.entries.length, 0);
            pushToast('ok', `Loaded ${res.archives.length} container(s) (${count.toLocaleString()} tracks).`);
          }
        }

        if (res.loadedDictionaries && res.loadedDictionaries.length > 0) {
          window.wwiseApi.getToolStatus().then(setToolStatus).catch(() => {});
          pushToast(
            'ok',
            `Loaded ${res.loadedDictionaries.length} Wwise name dictionary file(s) — refreshed track context.`
          );
        }

        if (res.matchedReplacements.length > 0) {
          const entryLookup = new Map<string, AudioEntry>();
          for (const arch of mergedArchives) {
            for (const entry of arch.entries) {
              entryLookup.set(entry.uid, entry);
            }
          }
          const pending: PendingReplacement[] = [];
          for (const match of res.matchedReplacements) {
            const entry = entryLookup.get(match.entryUid);
            if (!entry) continue;
            pending.push(
              createPendingReplacement(entry, match.sourcePath, match.sourceName, match.sourceSize)
            );
          }
          if (pending.length > 0) {
            setOverwriteBatch((prev) => enqueueOverwriteItems(prev, pending));
          }
        }

        for (const u of res.unmatchedFiles.slice(0, 3)) {
          pushToast('warn', `${u.name}: ${u.reason}`);
        }
      } catch (err) {
        pushToast('err', err instanceof Error ? err.message : String(err));
      }
    },
    [pushToast]
  );

  const loadPreview = useCallback(
    (entry: AudioEntry, mode: 'original' | 'replacement', options?: { debounceMs?: number }) => {
      if (previewDebounceTimerRef.current !== null) {
        window.clearTimeout(previewDebounceTimerRef.current);
        previewDebounceTimerRef.current = null;
      }

      const requestId = ++previewReqIdRef.current;
      setActiveEntryUid(entry.uid);
      setPreviewSource(mode);
      setPreviewUrl(null);
      setPreviewLoading(true);
      setPreviewError(null);

      const runDecode = async () => {
        try {
          const override = mode === 'replacement' ? entry.replacementPath : null;
          const res = await window.wwiseApi.previewEntry(entry.archiveId, entry.uid, override);
          if (previewReqIdRef.current !== requestId) return;
          setPreviewUrl(res.url);
        } catch (err) {
          if (previewReqIdRef.current !== requestId) return;
          setPreviewUrl(null);
          setPreviewError(err instanceof Error ? err.message : String(err));
        } finally {
          if (previewReqIdRef.current === requestId) {
            setPreviewLoading(false);
          }
        }
      };

      const delay = options?.debounceMs ?? 0;
      if (delay > 0) {
        previewDebounceTimerRef.current = window.setTimeout(() => {
          previewDebounceTimerRef.current = null;
          void runDecode();
        }, delay);
      } else {
        void runDecode();
      }
    },
    []
  );

  const handlePlayEntry = useCallback(
    (entry: AudioEntry, options?: { debounceMs?: number }) => {
      loadPreview(entry, entry.replacementPath ? 'replacement' : 'original', options);
    },
    [loadPreview]
  );

  const applyReplacements = useCallback(
    (items: PendingReplacement[]) => {
      if (items.length === 0) return;
      const byUid = new Map(items.map((item) => [item.entryUid, item]));
      setArchives((prev) =>
        prev.map((a) => {
          let changed = false;
          const entries = a.entries.map((e) => {
            const rep = byUid.get(e.uid);
            if (!rep) return e;
            changed = true;
            return {
              ...e,
              replacementPath: rep.sourcePath,
              replacementName: rep.sourceName,
              replacementSize: rep.sourceSize,
            };
          });
          return changed ? { ...a, entries } : a;
        })
      );

      if (activeEntryUid && previewSource === 'replacement') {
        const updated = byUid.get(activeEntryUid);
        if (updated) {
          const currentEntry = archivesRef.current
            .flatMap((a) => a.entries)
            .find((e) => e.uid === activeEntryUid);
          if (currentEntry) {
            void loadPreview(
              {
                ...currentEntry,
                replacementPath: updated.sourcePath,
                replacementName: updated.sourceName,
                replacementSize: updated.sourceSize,
              },
              'replacement'
            );
          }
        }
      }
    },
    [activeEntryUid, previewSource, loadPreview]
  );

  const requestEntryReplacement = useCallback(
    (entry: AudioEntry, filePath: string, fileName: string, fileSize: number) => {
      const pending = createPendingReplacement(entry, filePath, fileName, fileSize);
      setOverwriteBatch((prev) => enqueueOverwriteItems(prev, [pending]));
    },
    []
  );

  const handleOverwriteDecision = useCallback(
    (decision: OverwriteDecision) => {
      if (!overwriteBatch) return;
      const resolution = resolveOverwriteDecision(overwriteBatch, decision);
      setOverwriteBatch(resolution.nextState);

      if (resolution.toApply.length > 0) {
        applyReplacements(resolution.toApply);
      }

      if (resolution.completedSummary) {
        const { appliedCount, skippedCount, totalCount, lastApplied, lastSkipped } =
          resolution.completedSummary;
        if (appliedCount > 0) {
          if (totalCount === 1 && lastApplied) {
            pushToast('info', `Queued "${lastApplied.sourceName}" as replacement.`);
          } else {
            const skipNote = skippedCount > 0 ? ` (${skippedCount} skipped)` : '';
            pushToast('ok', `Queued ${appliedCount} replacement track(s)${skipNote}.`);
          }
        } else if (skippedCount > 0) {
          if (totalCount === 1 && lastSkipped) {
            pushToast('info', `Kept existing audio for track ${lastSkipped.entryId}.`);
          } else {
            pushToast('info', `Overwrite cancelled (${skippedCount} track(s) unchanged).`);
          }
        }
      }
    },
    [overwriteBatch, applyReplacements, pushToast]
  );

  const clearEntryReplacement = useCallback((entryUid: string) => {
    setArchives((prev) =>
      prev.map((a) => ({
        ...a,
        entries: a.entries.map((e) =>
          e.uid !== entryUid
            ? e
            : { ...e, replacementPath: null, replacementName: null, replacementSize: null }
        ),
      }))
    );
  }, []);

  const handleUnpack = async (onlySelected: boolean) => {
    if (!activeArchive) return;
    const uids = onlySelected
      ? activeArchive.entries.filter((e) => selectedUids.has(e.uid)).map((e) => e.uid)
      : activeArchive.entries.map((e) => e.uid);
    if (uids.length === 0) return;
    const outDir = await window.wwiseApi.pickFolder(`Choose Unpack Output Folder (${exportFormat.toUpperCase()})`);
    if (!outDir) return;
    try {
      const res = await window.wwiseApi.unpackEntries({
        archiveId: activeArchive.id,
        entryUids: uids,
        outputDir: outDir,
        format: exportFormat,
        createArchiveSubfolder: true,
        writeManifest: true,
      });
      const failNote = res.failed.length > 0 ? ` (${res.failed.length} failed)` : '';
      pushToast(res.failed.length > 0 ? 'warn' : 'ok', `Unpacked ${res.succeeded} track(s) to ${exportFormat.toUpperCase()}${failNote}.`, res.outputDir);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setProgress(null);
    }
  };

  const handleConfirmPack = async (opts: { outputPath: string; encodeProfile: EncodeProfileId; createBackup: boolean }) => {
    if (!activeArchive) return;
    setShowPackModal(false);
    try {
      const res = await window.wwiseApi.packArchive({
        archiveId: activeArchive.id,
        outputPath: opts.outputPath,
        encodeProfile: opts.encodeProfile,
        wwiseExecutablePath: toolStatus?.selectedWwisePath ?? null,
        createBackup: opts.createBackup,
        replacements: modifiedInActive.map((e) => ({ entryUid: e.uid, sourcePath: e.replacementPath! })),
      });
      pushToast('ok', `Packed ${res.replacedCount} track(s) via ${res.encoderUsed}${res.backupPath ? ' (.bak saved)' : ''}!`, res.outputPath);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setProgress(null);
    }
  };

  const selectedInActiveCount = useMemo(
    () => (activeArchive ? activeArchive.entries.filter((e) => selectedUids.has(e.uid)).length : 0),
    [activeArchive, selectedUids]
  );

  const handleOpenDialog = async () => {
    const picked = await window.wwiseApi.pickFiles('containers');
    if (picked.length > 0) await ingestPaths(picked);
  };

  const handleRemoveArchive = async (id: string) => {
    await window.wwiseApi.removeArchive(id);
    if (activeEntry?.archiveId === id) {
      previewReqIdRef.current += 1;
      if (previewDebounceTimerRef.current !== null) {
        window.clearTimeout(previewDebounceTimerRef.current);
        previewDebounceTimerRef.current = null;
      }
      setActiveEntryUid(null);
      setPreviewUrl(null);
      setPreviewLoading(false);
      setPreviewError(null);
    }
    setArchives((prev) => {
      const next = prev.filter((a) => a.id !== id);
      if (activeArchiveId === id) setActiveArchiveId(next[0]?.id ?? null);
      return next;
    });
  };

  const handlePickRowReplacement = async (entry: AudioEntry) => {
    const picked = await window.wwiseApi.pickFiles('audio');
    if (!picked[0]) return;
    const fp = picked[0];
    const size = await window.wwiseApi.getFileSize(fp).catch(() => 0);
    requestEntryReplacement(entry, fp, fp.split(/[\\/]/).pop() || fp, size);
  };

  const handleVisibleUidsChange = useCallback((uids: string[]) => {
    visibleEntryUidsRef.current = uids;
    setVisibleEntryCount(uids.length);
  }, []);

  const handleAnalyzeVisible = async () => {
    if (!activeArchive) return;
    const uids = visibleEntryUidsRef.current;
    if (uids.length === 0) return;
    try {
      const res = await window.wwiseApi.analyzeEntries({
        archiveId: activeArchive.id,
        entryUids: uids,
      });
      setArchives((prev) =>
        prev.map((a) => {
          if (a.id !== res.archiveId) return a;
          return {
            ...a,
            entries: a.entries.map((e) =>
              res.profiles[e.uid] ? { ...e, acousticProfile: res.profiles[e.uid] } : e
            ),
          };
        })
      );
      const cacheNote = res.cachedCount > 0 ? ` (${res.cachedCount} cached)` : '';
      const failNote = res.failedCount > 0 ? `, ${res.failedCount} failed` : '';
      pushToast(
        res.failedCount > 0 ? 'warn' : 'ok',
        `Analyzed ${res.analyzedCount} track(s)${cacheNote}${failNote}. Sort by Signal (Crest) to surface shots & impacts.`
      );
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setProgress(null);
    }
  };

  const handleBrowseHashDict = async () => {
    const updated = await window.wwiseApi.browseHashDictionary();
    if (!updated) return;
    setToolStatus(updated.status);
    setArchives((prev) => mergeArchivesPreservingReplacements(prev, updated.archives));
    pushToast(
      'ok',
      `Dictionary updated (${updated.status.hashDictEntryCount.toLocaleString()} names indexed) — refreshed track context.`
    );
  };

  const handleRemoveHashDict = async (dictPath: string) => {
    const updated = await window.wwiseApi.removeHashDictionary(dictPath);
    setToolStatus(updated.status);
    setArchives((prev) => mergeArchivesPreservingReplacements(prev, updated.archives));
    pushToast('info', 'Removed dictionary file and refreshed track context.');
  };

  const currentOverwriteItem = overwriteBatch ? overwriteBatch.queue[overwriteBatch.index] ?? null : null;

  return (
    <div
      className="app-shell"
      onDragEnter={(e) => {
        if (!isFileDragEvent(e.dataTransfer?.types)) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setGlobalDragging(true);
      }}
      onDragOver={(e) => {
        if (!isFileDragEvent(e.dataTransfer?.types)) return;
        e.preventDefault();
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        const related = e.relatedTarget as Node | null;
        if (!related || !e.currentTarget.contains(related)) {
          resetDragState();
          return;
        }
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) resetDragState();
      }}
      onDropCapture={() => {
        resetDragState();
      }}
      onDrop={(e) => {
        e.preventDefault();
        resetDragState();
        const paths = Array.from(e.dataTransfer.files)
          .map((f) => window.wwiseApi.getPathForFile(f))
          .filter(Boolean);
        if (tab === 'archives') void ingestPaths(paths);
      }}
    >
      <TopBar
        tab={tab}
        toolStatus={toolStatus}
        onChangeTab={setTab}
        onOpenSettings={() => setShowSettings(true)}
      />

      {progress && (
        <div className="progress-strip">
          <strong>{progress.message}</strong>
          <div className="progress-track">
            <div
              className="progress-fill"
              style={{
                width: `${Math.round((progress.completed / Math.max(1, progress.total)) * 100)}%`,
              }}
            />
          </div>
          <span className="mono muted-small">{progress.currentItem}</span>
        </div>
      )}

      {tab === 'converter' ? (
        <WemConverterView
          toolStatus={toolStatus}
          busy={Boolean(progress)}
          onOpenSettings={() => setShowSettings(true)}
          onNotify={(msg, openPath) => pushToast('ok', msg, openPath)}
          onError={(msg) => pushToast('err', msg)}
        />
      ) : (
        <div className="workspace">
          <ArchiveSidebar
            archives={archives}
            activeArchiveId={activeArchiveId}
            onSelectArchive={setActiveArchiveId}
            onRemoveArchive={handleRemoveArchive}
            onOpenFiles={handleOpenDialog}
          />
          <main className="main-pane">
            {activeArchive ? (
              <>
                <ArchiveActionBar
                  archive={activeArchive}
                  exportFormat={exportFormat}
                  selectedCount={selectedInActiveCount}
                  modifiedCount={modifiedInActive.length}
                  visibleCount={visibleEntryCount}
                  busy={Boolean(progress)}
                  onChangeFormat={setExportFormat}
                  onUnpackAll={() => handleUnpack(false)}
                  onUnpackSelected={() => handleUnpack(true)}
                  onAnalyzeVisible={handleAnalyzeVisible}
                  onOpenPack={() => setShowPackModal(true)}
                />
                {activeArchive.warnings.map((w, idx) => (
                  <div key={idx} className="warning-banner">
                    <AlertTriangle size={14} /> {w}
                  </div>
                ))}
                <TrackTable
                  entries={activeArchive.entries}
                  selectedUids={selectedUids}
                  activeEntryUid={activeEntryUid}
                  canRepack={activeArchive.canRepack}
                  keyboardBlocked={Boolean(showSettings || showPackModal || currentOverwriteItem)}
                  onVisibleUidsChange={handleVisibleUidsChange}
                  onToggleSelect={(uid) =>
                    setSelectedUids((prev) => {
                      const next = new Set(prev);
                      next.has(uid) ? next.delete(uid) : next.add(uid);
                      return next;
                    })
                  }
                  onToggleSelectAll={(uids, checked) =>
                    setSelectedUids((prev) => {
                      const next = new Set(prev);
                      for (const u of uids) checked ? next.add(u) : next.delete(u);
                      return next;
                    })
                  }
                  onPlayEntry={handlePlayEntry}
                  onRowDragActiveChange={setRowDragActive}
                  onDropReplacementOnRow={(entry, fp, name, size) =>
                    requestEntryReplacement(entry, fp, name, size)
                  }
                  onPickReplacementForRow={handlePickRowReplacement}
                  onClearReplacement={clearEntryReplacement}
                />
              </>
            ) : (
              <HeroDropzone onBrowse={handleOpenDialog} />
            )}
          </main>
        </div>
      )}

      <AudioPlayerBar
        entry={activeEntry}
        previewUrl={previewUrl}
        previewSource={previewSource}
        loading={previewLoading}
        error={previewError}
        onSwitchSource={(mode) => activeEntry && loadPreview(activeEntry, mode)}
      />

      {globalDragging && tab === 'archives' && !rowDragActive && (
        <div className="drag-overlay">
          <Upload size={44} className="text-accent" />
          <h2>Drop .PCK, .BNK, .WEM or Replacement Audio Folder</h2>
          <p className="muted-text">
            Containers open immediately; audio files named by Wwise ID auto-match loaded tracks.
          </p>
        </div>
      )}

      {currentOverwriteItem && overwriteBatch && (
        <OverwriteConfirmModal
          item={currentOverwriteItem}
          currentIndex={overwriteBatch.index}
          totalCount={overwriteBatch.queue.length}
          onDecision={handleOverwriteDecision}
        />
      )}

      {showSettings && (
        <SettingsModal
          status={toolStatus}
          onClose={() => setShowSettings(false)}
          onSelectWwise={async (exe) => setToolStatus(await window.wwiseApi.setWwiseExecutable(exe))}
          onBrowseWwise={async () => {
            const updated = await window.wwiseApi.browseWwiseExecutable();
            if (updated) setToolStatus(updated);
          }}
          onBrowseHashDict={handleBrowseHashDict}
          onRemoveHashDict={handleRemoveHashDict}
        />
      )}

      {showPackModal && activeArchive && (
        <PackModal
          archive={activeArchive}
          modifiedEntries={modifiedInActive}
          toolStatus={toolStatus}
          onClose={() => setShowPackModal(false)}
          onOpenSettings={() => {
            setShowPackModal(false);
            setShowSettings(true);
          }}
          onConfirmPack={handleConfirmPack}
        />
      )}

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((x) => x.id !== id))}
      />
    </div>
  );
}
