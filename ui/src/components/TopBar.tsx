import React from 'react';
import { AudioWaveform, FolderOpen, Settings, Sparkles } from 'lucide-react';
import { ToolStatus } from '../../shared/types';

interface TopBarProps {
  tab: 'archives' | 'converter';
  toolStatus: ToolStatus | null;
  onChangeTab: (tab: 'archives' | 'converter') => void;
  onOpenSettings: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  tab,
  toolStatus,
  onChangeTab,
  onOpenSettings,
}) => (
  <header className="topbar">
    <div className="brand">
      <div className="brand-logo">
        <AudioWaveform size={17} />
      </div>
      <div>
        <div className="brand-title">Wwise Audio Studio</div>
        <div className="brand-sub">Drag &amp; Drop .PCK / .BNK / .WEM Unpacker &amp; Repacker</div>
      </div>
    </div>

    <nav className="nav-tabs">
      <button
        className={`nav-tab ${tab === 'archives' ? 'active' : ''}`}
        onClick={() => onChangeTab('archives')}
      >
        <FolderOpen size={14} /> Archive Unpack &amp; Pack
      </button>
      <button
        className={`nav-tab ${tab === 'converter' ? 'active' : ''}`}
        onClick={() => onChangeTab('converter')}
      >
        <Sparkles size={14} /> Audio &rarr; .WEM Converter
      </button>
    </nav>

    <div className="topbar-right">
      <button className="status-pill" onClick={onOpenSettings}>
        <span className={`status-dot ${toolStatus?.selectedWwisePath ? 'ok' : 'warn'}`} />
        <span>
          {toolStatus?.selectedWwisePath
            ? 'Wwise Vorbis/Opus CLI Ready'
            : 'Decoder Ready (PCM Pack / Setup Wwise CLI)'}
        </span>
        <Settings size={13} />
      </button>
    </div>
  </header>
);
