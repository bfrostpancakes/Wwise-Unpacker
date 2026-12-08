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
import { WemConverterView } from './components/WemConverterView';
import { HeroDropzone } from './components/HeroDropzone';
import { ToastMessage, ToastStack } from './components/ToastStack';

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
  const [globalDragging, setGlobalDragging] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const dragDepthRef = useRef(0);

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
        if (res.archives.length > 0) {
          setArchives((prev) => {
            const map = new Map(prev.map((a) => [a.id, a]));
            for (const a of res.archives) map.set(a.id, a);
            return Array.from(map.values());
          });
          setActiveArchiveId(res.archives[res.archives.length - 1].id);
          setTab('archives');
          const count = res.archives.reduce((s, a) => s + a.entries.length, 0);
          pushToast('ok', `Loaded ${res.archives.length} container(s) (${count.toLocaleString()} tracks).`);
        }

        if (res.matchedReplacements.length > 0) {
          setArchives((prev) =>
            prev.map((arch) => ({
              ...arch,
              entries: arch.entries.map((entry) => {
                const match = res.matchedReplacements.find((m) => m.entryUid === entry.uid);
                return match
                  ? {
                      ...entry,
                      replacementPath: match.sourcePath,
                      replacementName: match.sourceName,
                      replacementSize: match.sourceSize,
                    }
                  : entry;
              }),
            }))
          );
          pushToast('ok', `Auto-matched ${res.matchedReplacements.length} replacement track(s) by Wwise ID.`);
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

  const loadPreview = useCallback(async (entry: AudioEntry, mode: 'original' | 'replacement') => {
    setActiveEntryUid(entry.uid);
    setPreviewSource(mode);
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const override = mode === 'replacement' ? entry.replacementPath : null;
      const res = await window.wwiseApi.previewEntry(entry.archiveId, entry.uid, override);
      setPreviewUrl(res.url);
    } catch (err) {
      setPreviewUrl(null);
      setPreviewError(err instanceof Error ? err.message : String(err));
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  const setEntryReplacement = useCallback(
    (archiveId: string, entryUid: string, filePath: string, fileName: string, fileSize: number) => {
      setArchives((prev) =>
        prev.map((a) =>
          a.id !== archiveId
            ? a
            : {
                ...a,
                entries: a.entries.map((e) =>
                  e.uid !== entryUid
                    ? e
                    : { ...e, replacementPath: filePath, replacementName: fileName, replacementSize: fileSize }
                ),
              }
        )
      );
      pushToast('info', `Queued "${fileName}" as replacement.`);
    },
    [pushToast]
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
    setEntryReplacement(entry.archiveId, entry.uid, fp, fp.split(/[\\/]/).pop() || fp, 0);
  };

  return (
    <div
      className="app-shell"
      onDragEnter={(e) => {
        e.preventDefault();
        dragDepthRef.current += 1;
        setGlobalDragging(true);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={(e) => {
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setGlobalDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setGlobalDragging(false);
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
                  busy={Boolean(progress)}
                  onChangeFormat={setExportFormat}
                  onUnpackAll={() => handleUnpack(false)}
                  onUnpackSelected={() => handleUnpack(true)}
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
                  onPlayEntry={(entry) =>
                    loadPreview(entry, entry.replacementPath ? 'replacement' : 'original')
                  }
                  onDropReplacementOnRow={(entry, fp, name, size) =>
                    setEntryReplacement(entry.archiveId, entry.uid, fp, name, size)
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

      {globalDragging && (
        <div className="drag-overlay">
          <Upload size={44} className="text-accent" />
          <h2>Drop .PCK, .BNK, .WEM or Replacement Audio Folder</h2>
          <p className="muted-text">
            Containers open immediately; audio files named by Wwise ID auto-match loaded tracks.
          </p>
        </div>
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
