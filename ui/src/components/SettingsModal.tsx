import React from 'react';
import { CheckCircle2, AlertTriangle, FolderSearch, X, Cpu, BookOpen, Trash2 } from 'lucide-react';
import { ToolStatus } from '../../shared/types';

interface SettingsModalProps {
  status: ToolStatus | null;
  onClose: () => void;
  onSelectWwise: (exePath: string | null) => void;
  onBrowseWwise: () => void;
  onBrowseHashDict: () => void;
  onRemoveHashDict: (dictPath: string) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  status,
  onClose,
  onSelectWwise,
  onBrowseWwise,
  onBrowseHashDict,
  onRemoveHashDict,
}) => {
  if (!status) return null;

  const toolItems = [
    {
      name: 'vgmstream-cli.exe',
      ok: status.vgmstreamAvailable,
      role: 'Universal Wwise decoder (Vorbis, WEM Opus, PTADPCM, ADPCM, PCM)',
    },
    {
      name: 'ww2ogg.exe + revorb.exe',
      ok: status.ww2oggAvailable && status.revorbAvailable,
      role: 'Lossless Wwise Vorbis -> OGG stream rebuilder',
    },
    {
      name: 'ffmpeg.exe',
      ok: status.ffmpegAvailable,
      role: 'MP3 / OGG / WAV transcoding & PCM normalization',
    },
    {
      name: 'quickbms.exe + wavescan.bms',
      ok: status.quickbmsAvailable,
      role: 'Non-interactive fallback scanner for raw/non-standard archives',
    },
  ];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-lg" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-row">
            <Cpu size={18} />
            <h2>Codec &amp; Wwise CLI Settings</h2>
          </div>
          <button className="btn-icon" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <section className="settings-section">
            <h3>Bundled Decoding &amp; Transcoding Tools</h3>
            <p className="muted-text">Tools directory: <code className="mono">{status.toolsDir}</code></p>
            <div className="tool-grid">
              {toolItems.map((t) => (
                <div key={t.name} className="tool-row">
                  {t.ok ? (
                    <CheckCircle2 size={16} className="text-ok" />
                  ) : (
                    <AlertTriangle size={16} className="text-warn" />
                  )}
                  <div>
                    <div className="tool-name">{t.name}</div>
                    <div className="tool-role">{t.role}</div>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="settings-section">
            <h3>Wwise Vorbis &amp; WEM Opus CLI Encoder (Audiokinetic Wwise)</h3>
            <p className="muted-text">
              For packing compressed <strong>Wwise Vorbis</strong> or <strong>WEM Opus</strong> (.wem) files
              matching Assassin&apos;s Creed &amp; other Wwise titles, select an installed{' '}
              <code>WwiseConsole.exe</code> (2021+) or <code>WwiseCLI.exe</code> (2016–2019).
              Without Wwise installed, you can still use <strong>Direct .WEM Passthrough</strong> and the{' '}
              <strong>Built-in Wwise PCM</strong> encoder.
            </p>

            {status.wwiseInstalls.length > 0 ? (
              <div className="wwise-list">
                {status.wwiseInstalls.map((inst) => (
                  <label key={inst.id} className="wwise-option">
                    <input
                      type="radio"
                      name="wwiseExe"
                      checked={status.selectedWwisePath?.toLowerCase() === inst.executablePath.toLowerCase()}
                      onChange={() => onSelectWwise(inst.executablePath)}
                    />
                    <div className="wwise-option-info">
                      <div className="wwise-option-title">
                        <strong>Wwise {inst.version}</strong>
                        <span className="badge badge-vorbis">Vorbis</span>
                        {inst.supportsOpus && <span className="badge badge-opus">WEM Opus</span>}
                        <span className="badge badge-pcm">{inst.kind === 'console' ? 'WwiseConsole' : 'WwiseCLI'}</span>
                      </div>
                      <div className="mono muted-small">{inst.executablePath}</div>
                    </div>
                  </label>
                ))}
              </div>
            ) : (
              <div className="callout-warn">
                <AlertTriangle size={16} />
                <div>
                  No local Audiokinetic Wwise installation was auto-detected under{' '}
                  <code>C:\Program Files (x86)\Audiokinetic</code> or <code>%WWISEROOT%</code>.
                  Install the free Audiokinetic Wwise Authoring tool via Audiokinetic Launcher to unlock
                  Wwise Vorbis &amp; Opus encoding, or browse manually below.
                </div>
              </div>
            )}

            <div className="settings-actions">
              <button className="btn-secondary" onClick={onBrowseWwise}>
                <FolderSearch size={15} />
                Browse for WwiseConsole.exe / WwiseCLI.exe...
              </button>
            </div>
          </section>

          <section className="settings-section">
            <h3>Wwise Name Dictionary (FNV-1 / wwnames.txt)</h3>
            <p className="muted-text">
              Resolves hashed Wwise Bank, Event, and Bus IDs back to readable names in-place without
              reloading open containers. Compatible with <code>wwiser</code> <code>wwnames.txt</code>{' '}
              wordlists (you can also drop a <code>.txt</code> list directly onto the app window).
            </p>
            <div className="dict-summary">
              <div className="dict-summary-left">
                <BookOpen size={15} className="text-accent" />
                <span>
                  <strong>{status.hashDictEntryCount.toLocaleString()}</strong> hash name(s) indexed
                </span>
                {status.defaultHashDictAvailable && (
                  <span className="badge badge-ok">Default list active</span>
                )}
              </div>
              <button className="btn-secondary btn-xs" onClick={onBrowseHashDict}>
                <FolderSearch size={14} /> Load wwnames.txt...
              </button>
            </div>
            {status.userHashDictPaths.length > 0 && (
              <div className="dict-file-list">
                {status.userHashDictPaths.map((dictPath) => (
                  <div key={dictPath} className="dict-file-row">
                    <span className="mono truncate" title={dictPath}>
                      {dictPath}
                    </span>
                    <button
                      className="btn-ghost btn-xs text-err"
                      title="Remove dictionary file"
                      onClick={() => onRemoveHashDict(dictPath)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="modal-footer">
          <button className="btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
