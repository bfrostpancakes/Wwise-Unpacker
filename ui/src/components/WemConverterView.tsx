import React, { useState } from 'react';
import { Upload, FileAudio, Trash2, PlayCircle, FolderOpen, AlertTriangle } from 'lucide-react';
import { ENCODE_PROFILES, EncodeProfileId, ToolStatus } from '../../shared/types';
import { isFileDragEvent } from '../replacementFlow';

interface WemConverterViewProps {
  toolStatus: ToolStatus | null;
  busy: boolean;
  onOpenSettings: () => void;
  onNotify: (msg: string, openPath?: string) => void;
  onError: (msg: string) => void;
}

export const WemConverterView: React.FC<WemConverterViewProps> = ({
  toolStatus,
  busy,
  onOpenSettings,
  onNotify,
  onError,
}) => {
  const hasWwise = Boolean(toolStatus?.selectedWwisePath);
  const [files, setFiles] = useState<string[]>([]);
  const [profileId, setProfileId] = useState<EncodeProfileId>(
    hasWwise ? 'wwise-vorbis-high' : 'builtin-pcm'
  );
  const [dragging, setDragging] = useState(false);

  const selectedProfile = ENCODE_PROFILES.find((p) => p.id === profileId) ?? ENCODE_PROFILES[0];
  const needsWwise = selectedProfile.requiresWwiseCli && !hasWwise;

  const addPaths = (newPaths: string[]) => {
    setFiles((prev) => {
      const set = new Set(prev);
      for (const p of newPaths) set.add(p);
      return Array.from(set);
    });
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    const paths = Array.from(e.dataTransfer.files)
      .map((f) => window.wwiseApi.getPathForFile(f))
      .filter(Boolean);
    addPaths(paths);
  };

  const handleBrowse = async () => {
    const picked = await window.wwiseApi.pickFiles('audio');
    if (picked.length > 0) addPaths(picked);
  };

  const handleConvert = async () => {
    if (files.length === 0) return;
    const outDir = await window.wwiseApi.pickFolder('Select Output Folder for .WEM Files');
    if (!outDir) return;
    try {
      const res = await window.wwiseApi.convertStandaloneToWem({
        inputPaths: files,
        outputDir: outDir,
        encodeProfile: profileId,
        wwiseExecutablePath: toolStatus?.selectedWwisePath ?? null,
      });
      onNotify(
        `Encoded ${res.converted.length} .WEM file(s) using ${res.encoderUsed}.`,
        res.outputDir
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="converter-view">
      <div className="converter-card">
        <div className="converter-header">
          <div>
            <h2>Standalone Audio &rarr; Wwise .WEM Batch Converter</h2>
            <p className="muted-text">
              Drop <code>.wav</code>, <code>.ogg</code>, <code>.mp3</code>, or <code>.flac</code> files
              to encode game-ready Wwise Vorbis, WEM Opus, ADPCM, or PCM <code>.wem</code> binaries.
            </p>
          </div>
          <button className="btn-secondary" onClick={handleBrowse}>
            <FolderOpen size={15} /> Add Audio Files
          </button>
        </div>

        <div
          className={`dropzone-box ${dragging ? 'dropzone-active' : ''}`}
          onDragOver={(e) => {
            if (!isFileDragEvent(e.dataTransfer?.types)) return;
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(e) => {
            const related = e.relatedTarget as Node | null;
            if (related && e.currentTarget.contains(related)) return;
            setDragging(false);
          }}
          onDrop={handleDrop}
        >
          <Upload size={28} />
          <div>
            <strong>Drag &amp; Drop audio files here</strong>
            <div className="muted-small">WAV, OGG, MP3, FLAC &rarr; .WEM</div>
          </div>
        </div>

        <div className="converter-controls">
          <div className="form-group">
            <label className="form-label">Output Wwise Codec Profile</label>
            <select
              className="select-input"
              value={profileId}
              onChange={(e) => setProfileId(e.target.value as EncodeProfileId)}
            >
              {ENCODE_PROFILES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                  {p.requiresWwiseCli && !hasWwise ? ' [Requires Wwise CLI]' : ''}
                </option>
              ))}
            </select>
            <p className="muted-small">{selectedProfile.description}</p>
          </div>

          {needsWwise && (
            <div className="callout-warn">
              <AlertTriangle size={16} />
              <div>
                Selected profile needs Audiokinetic Wwise CLI.{' '}
                <button className="btn-link" onClick={onOpenSettings}>
                  Configure WwiseConsole.exe
                </button>{' '}
                or switch to <strong>Built-in Wwise PCM</strong>.
              </div>
            </div>
          )}
        </div>

        {files.length > 0 && (
          <div className="converter-list">
            <div className="converter-list-head">
              <span>{files.length} file(s) queued</span>
              <button className="btn-ghost btn-xs" onClick={() => setFiles([])}>
                Clear All
              </button>
            </div>
            {files.map((f) => (
              <div key={f} className="converter-file-row">
                <FileAudio size={15} className="text-accent" />
                <span className="truncate mono">{f}</span>
                <button
                  className="btn-icon"
                  onClick={() => setFiles((prev) => prev.filter((x) => x !== f))}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="converter-footer">
          <button
            className="btn-primary"
            disabled={busy || files.length === 0 || needsWwise}
            onClick={handleConvert}
          >
            <PlayCircle size={16} />
            Encode {files.length || ''} File{files.length === 1 ? '' : 's'} to .WEM
          </button>
        </div>
      </div>
    </div>
  );
};
