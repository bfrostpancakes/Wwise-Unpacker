import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play, Volume2, RotateCcw } from 'lucide-react';
import { AudioEntry } from '../../shared/types';
import { codecLabel, formatAcousticTag, formatBankLabel, formatContainerKind, formatDuration } from '../formatters';

interface AudioPlayerBarProps {
  entry: AudioEntry | null;
  previewUrl: string | null;
  previewSource: 'original' | 'replacement';
  loading: boolean;
  error: string | null;
  onSwitchSource: (mode: 'original' | 'replacement') => void;
}

export const AudioPlayerBar: React.FC<AudioPlayerBarProps> = ({
  entry,
  previewUrl,
  previewSource,
  loading,
  error,
  onSwitchSource,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.85);
  const [mediaError, setMediaError] = useState<string | null>(null);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = volume;
  }, [volume]);

  useEffect(() => {
    const audio = audioRef.current;
    setMediaError(null);
    if (!audio || !previewUrl) {
      if (audio) {
        audio.pause();
        audio.currentTime = 0;
      }
      setPlaying(false);
      setCurrentTime(0);
      setDuration(0);
      return;
    }
    audio.src = previewUrl;
    audio.currentTime = 0;
    audio
      .play()
      .then(() => setPlaying(true))
      .catch(() => setPlaying(false));
  }, [previewUrl]);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio || !previewUrl) return;
    if (audio.paused) {
      audio.play().then(() => setPlaying(true)).catch(() => {});
    } else {
      audio.pause();
      setPlaying(false);
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    if (audioRef.current) {
      audioRef.current.currentTime = val;
      setCurrentTime(val);
    }
  };

  const activeError = error ?? mediaError;

  return (
    <footer className="player-bar">
      <audio
        ref={audioRef}
        onTimeUpdate={() => setCurrentTime(audioRef.current?.currentTime ?? 0)}
        onLoadedMetadata={() => setDuration(audioRef.current?.duration ?? 0)}
        onEnded={() => setPlaying(false)}
        onError={() => {
          setPlaying(false);
          const code = audioRef.current?.error?.code;
          const detail =
            code === 3
              ? 'Audio decode failed'
              : code === 4
                ? 'Audio format not supported'
                : 'Audio playback error';
          setMediaError(detail);
        }}
      />

      <div className="player-left">
        <button
          className="btn-icon-circle"
          onClick={togglePlay}
          disabled={!previewUrl || loading}
          title={playing ? 'Pause' : 'Play'}
        >
          {playing ? <Pause size={16} /> : <Play size={16} />}
        </button>

        <div className="player-meta">
          {entry ? (
            <>
              <div className="player-title">
                <span className="mono">{entry.id}</span>
                {(entry.cueName || entry.wwiseContext?.eventNames?.[0]) && (
                  <span className="player-cue">
                    ~ {entry.cueName || entry.wwiseContext?.eventNames?.[0]}
                  </span>
                )}
                <span className={`badge badge-${entry.codec}`}>{codecLabel(entry.codec)}</span>
                {entry.acousticProfile && entry.acousticProfile.tag !== 'general' && (
                  <span className={`badge badge-tag-${entry.acousticProfile.tag}`}>
                    {formatAcousticTag(entry.acousticProfile.tag)}
                  </span>
                )}
              </div>
              <div className="player-sub">
                {loading
                  ? 'Decoding audio preview...'
                  : activeError
                    ? `Preview error: ${activeError}`
                    : [
                        entry.archiveName,
                        `${entry.sampleRate || '?'} Hz`,
                        `${entry.channels || '?'} ch`,
                        entry.wwiseContext?.bankId
                          ? formatBankLabel(entry.wwiseContext.bankId, entry.wwiseContext.bankName)
                          : null,
                        entry.wwiseContext?.parentContainerId
                          ? `${formatContainerKind(entry.wwiseContext.parentContainerType)} #${entry.wwiseContext.parentContainerId}`
                          : null,
                        entry.wwiseContext?.busName ? `Bus: ${entry.wwiseContext.busName}` : null,
                      ]
                        .filter(Boolean)
                        .join(' • ')}
              </div>
            </>
          ) : (
            <div className="player-empty">
              Click any track row&apos;s Play button to preview audio — then press{' '}
              <kbd className="kbd-hint">Tab</kbd> / <kbd className="kbd-hint">Shift+Tab</kbd> to
              step through sounds.
            </div>
          )}
        </div>
      </div>

      <div className="player-center">
        <span className="time-label">{formatDuration(currentTime)}</span>
        <input
          type="range"
          className="seek-slider"
          min={0}
          max={duration || 1}
          step={0.05}
          value={Math.min(currentTime, duration || 1)}
          onChange={handleSeek}
          disabled={!previewUrl}
        />
        <span className="time-label">{formatDuration(duration || entry?.durationSec || null)}</span>
      </div>

      <div className="player-right">
        {entry?.replacementPath && (
          <div className="ab-toggle" title="Compare Original vs. Replacement Audio">
            <button
              className={previewSource === 'original' ? 'ab-btn active' : 'ab-btn'}
              onClick={() => onSwitchSource('original')}
            >
              Original
            </button>
            <button
              className={previewSource === 'replacement' ? 'ab-btn active-mod' : 'ab-btn'}
              onClick={() => onSwitchSource('replacement')}
            >
              Replaced
            </button>
          </div>
        )}
        <Volume2 size={15} className="muted-icon" />
        <input
          type="range"
          className="vol-slider"
          min={0}
          max={1}
          step={0.02}
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
        />
        {previewUrl && (
          <button
            className="btn-ghost btn-xs"
            title="Restart"
            onClick={() => {
              if (audioRef.current) {
                audioRef.current.currentTime = 0;
                audioRef.current.play().then(() => setPlaying(true)).catch(() => {});
              }
            }}
          >
            <RotateCcw size={13} />
          </button>
        )}
      </div>
    </footer>
  );
};
