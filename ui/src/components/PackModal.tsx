import React, { useState } from 'react';
import { PackageCheck, FolderOutput, X, ShieldCheck, AlertTriangle } from 'lucide-react';
import {
  AudioEntry,
  ENCODE_PROFILES,
  EncodeProfileId,
  LoadedArchive,
  ToolStatus,
} from '../../shared/types';
import { formatBytes } from '../formatters';

interface PackModalProps {
  archive: LoadedArchive;
  modifiedEntries: AudioEntry[];
  toolStatus: ToolStatus | null;
  onClose: () => void;
  onOpenSettings: () => void;
  onConfirmPack: (opts: {
    outputPath: string;
    encodeProfile: EncodeProfileId;
    createBackup: boolean;
  }) => void;
}

export const PackModal: React.FC<PackModalProps> = ({
  archive,
  modifiedEntries,
  toolStatus,
  onClose,
  onOpenSettings,
  onConfirmPack,
}) => {
  const hasWwise = Boolean(toolStatus?.selectedWwisePath);
  const allAreWem = modifiedEntries.every((e) =>
    (e.replacementPath ?? '').toLowerCase().endsWith('.wem')
  );

  const [outputPath, setOutputPath] = useState(archive.path);
  const [encodeProfile, setEncodeProfile] = useState<EncodeProfileId>(
    hasWwise ? 'wwise-vorbis-high' : 'builtin-pcm'
  );
  const [createBackup, setCreateBackup] = useState(true);

  const selectedProfile =
    ENCODE_PROFILES.find((p) => p.id === encodeProfile) ?? ENCODE_PROFILES[0];
  const needsWwiseWarning = !allAreWem && selectedProfile.requiresWwiseCli && !hasWwise;

  const browseSave = async () => {
    const ext = archive.type === 'bnk' ? 'bnk' : 'pck';
    const picked = await window.wwiseApi.pickSavePath(outputPath, ext);
    if (picked) setOutputPath(picked);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-lg" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-row">
            <PackageCheck size={18} />
            <h2>Pack / Export {archive.type.toUpperCase()} Container</h2>
          </div>
          <button className="btn-icon" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div className="pack-summary">
            <div>
              <span className="muted-text">Source:</span>{' '}
              <strong>{archive.name}</strong> ({formatBytes(archive.size)})
            </div>
            <div>
              <span className="muted-text">Replacements:</span>{' '}
              <strong className="text-mod">{modifiedEntries.length} track(s)</strong>
            </div>
          </div>

          <div className="form-group">
            <label className="form-label">Output File Path</label>
            <div className="input-with-btn">
              <input
                type="text"
                className="text-input mono"
                value={outputPath}
                onChange={(e) => setOutputPath(e.target.value)}
              />
              <button className="btn-secondary" onClick={browseSave}>
                <FolderOutput size={15} /> Browse...
              </button>
            </div>
          </div>

          <div className="form-group">
            <label className="form-label">
              Target Wwise .WEM Codec{' '}
              {allAreWem && <span className="badge badge-ok">Direct .WEM Passthrough</span>}
            </label>
            <select
              className="select-input"
              value={encodeProfile}
              onChange={(e) => setEncodeProfile(e.target.value as EncodeProfileId)}
              disabled={allAreWem}
            >
              {ENCODE_PROFILES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                  {p.requiresWwiseCli && !hasWwise ? ' [Requires Wwise CLI]' : ''}
                </option>
              ))}
            </select>
            <p className="muted-small">{selectedProfile.description}</p>

            {needsWwiseWarning && (
              <div className="callout-warn">
                <AlertTriangle size={16} />
                <div>
                  Requires Audiokinetic Wwise CLI.{' '}
                  <button className="btn-link" onClick={onOpenSettings}>
                    Configure WwiseConsole.exe
                  </button>{' '}
                  or choose <strong>Built-in Wwise PCM</strong>.
                </div>
              </div>
            )}
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={createBackup}
              onChange={(e) => setCreateBackup(e.target.checked)}
            />
            <ShieldCheck size={15} className="text-ok" />
            <span>Create <code>.bak</code> backup if overwriting existing file</span>
          </label>

          <div className="replacement-preview-list">
            {modifiedEntries.slice(0, 10).map((e) => (
              <div key={e.uid} className="replacement-preview-item">
                <span className="mono">{e.id}</span>
                <span className="muted-text">&larr;</span>
                <span className="truncate">{e.replacementName}</span>
                <span className="muted-small">{formatBytes(e.replacementSize ?? 0)}</span>
              </div>
            ))}
            {modifiedEntries.length > 10 && (
              <div className="muted-small">...and {modifiedEntries.length - 10} more</div>
            )}
          </div>
        </div>

        <div className="modal-footer">
          <button className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn-primary"
            disabled={!outputPath.trim() || needsWwiseWarning}
            onClick={() => onConfirmPack({ outputPath, encodeProfile, createBackup })}
          >
            <PackageCheck size={16} /> Pack &amp; Write Container
          </button>
        </div>
      </div>
    </div>
  );
};
