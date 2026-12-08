import React from 'react';
import { FolderOpen, Upload } from 'lucide-react';

interface HeroDropzoneProps {
  onBrowse: () => void;
}

export const HeroDropzone: React.FC<HeroDropzoneProps> = ({ onBrowse }) => (
  <div className="hero-dropzone">
    <div className="hero-card">
      <div className="hero-icon">
        <Upload size={28} />
      </div>
      <h1>Drop Wwise Audio Archives Here</h1>
      <p>
        Drop <code>.pck</code>, <code>.bnk</code>, or <code>.wem</code> files (such as
        Assassin&apos;s Creed <code>SoundData\PC\*.pck</code> or Life is Strange soundbanks) to
        inspect, preview, unpack, replace tracks, and repack cleanly.
      </p>
      <button className="btn-primary" onClick={onBrowse}>
        <FolderOpen size={15} /> Browse .PCK / .BNK / .WEM Files
      </button>
      <div className="hero-steps">
        <div className="hero-step">
          <strong>1. Drop &amp; Preview</strong>
          Instantly reads AKPK/BNK tables &amp; decodes Vorbis, WEM Opus, ADPCM, and PCM.
        </div>
        <div className="hero-step">
          <strong>2. Drag to Replace</strong>
          Drop any WAV/OGG/MP3/WEM onto a track row—or drop a folder named by Wwise ID.
        </div>
        <div className="hero-step">
          <strong>3. 1-Click Pack</strong>
          Encodes via Wwise Vorbis/Opus CLI (or Built-in PCM) and rebuilds aligned archives.
        </div>
      </div>
    </div>
  </div>
);
