import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  Maximize,
  Minimize,
  PictureInPicture2,
  Subtitles,
  Settings2,
  RotateCcw,
  Loader2,
  Upload,
  AlertTriangle,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatDuration, formatSpeed } from '../lib/format';
import type { MediaProbeResult, TorrentFileInfo, TorrentSessionInfo } from '../types/api';

interface VideoPlayerProps {
  torrent: TorrentSessionInfo;
  file: TorrentFileInfo;
  initialPositionSeconds?: number;
}

export const VideoPlayer: React.FC<VideoPlayerProps> = ({ torrent, file, initialPositionSeconds = 0 }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const subInputRef = useRef<HTMLInputElement>(null);

  const [probe, setProbe] = useState<MediaProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [selectedAudioIdx, setSelectedAudioIdx] = useState(0);
  const [audioSwitched, setAudioSwitched] = useState(false);
  const [streamStartOffset, setStreamStartOffset] = useState(0);
  const [bufferHealth, setBufferHealth] = useState<{ state: string; seconds: number } | null>(null);
  const stallTimerRef = useRef<number | undefined>(undefined);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const [showSubMenu, setShowSubMenu] = useState(false);
  const [activeSubUrl, setActiveSubUrl] = useState<string | null>(null);
  const [localSubUrl, setLocalSubUrl] = useState<string | null>(null);
  const [subFontSize, setSubFontSize] = useState<'sm' | 'md' | 'lg'>('md');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [resumedOnce, setResumedOnce] = useState(false);

  const hideTimerRef = useRef<number | undefined>(undefined);

  // Sidecar subtitles in the same torrent
  const sidecarSubs = torrent.files.filter((f) => f.mediaType === 'subtitle');

  const runProbe = useCallback(async () => {
    setProbing(true);
    try {
      const res = await api.probeFile(torrent.id, file.index);
      setProbe(res);
      return res;
    } catch {
      return null;
    } finally {
      setProbing(false);
    }
  }, [torrent.id, file.index]);

  // Probe media format on file change, retrying once if initial probe found no streams yet
  useEffect(() => {
    let cancelled = false;
    let retryTimer: number | undefined;
    setErrorMsg(null);
    setBuffering(true);
    setResumedOnce(false);
    setAudioSwitched(false);
    setStreamStartOffset(0);
    setSelectedAudioIdx(0);
    setProbe(null);

    runProbe().then((res) => {
      if (cancelled) return;
      if (!res || (res.audioTracks.length === 0 && res.subtitleTracks.length === 0)) {
        retryTimer = window.setTimeout(() => {
          if (!cancelled) void runProbe();
        }, 4000);
      }
    });

    return () => {
      cancelled = true;
      if (retryTimer) window.clearTimeout(retryTimer);
    };
  }, [runProbe]);

  const useRemux = audioSwitched || (probe !== null && !probe.directPlaySupported);

  // Attach Direct Play or lossless-video audio-remux source
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    setErrorMsg(null);
    setBuffering(true);

    if (useRemux) {
      const needsTranscode = probe !== null && !probe.canRemuxCopyVideo;
      video.src = api.remuxUrl(
        torrent.id,
        file.index,
        selectedAudioIdx,
        streamStartOffset,
        probe?.videoCodec,
        needsTranscode
      );
    } else {
      video.src = api.streamUrl(torrent.id, file.index);
    }
    video.load();
    if (useRemux) {
      video.play().catch(() => {});
    }
  }, [torrent.id, file.index, selectedAudioIdx, useRemux, streamStartOffset, probe?.videoCodec, probe?.canRemuxCopyVideo]);

  // Poll buffer health for current stream every 2s
  useEffect(() => {
    let active = true;
    const poll = () => {
      api
        .getStats(torrent.id)
        .then((res) => {
          if (!active) return;
          const b = res.bufferStates?.find((x) => x.fileIndex === file.index);
          if (b) setBufferHealth({ state: b.state, seconds: b.bufferSeconds });
        })
        .catch(() => {});
    };
    poll();
    const id = window.setInterval(poll, 2000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [torrent.id, file.index]);

  // Persist watch progress every 5 seconds
  useEffect(() => {
    const interval = window.setInterval(() => {
      const video = videoRef.current;
      if (!video || video.paused || !Number.isFinite(video.currentTime) || video.currentTime < 1) return;
      void api.saveProgress({
        torrentId: torrent.id,
        fileIndex: file.index,
        fileName: file.name,
        torrentName: torrent.name,
        positionSeconds: video.currentTime,
        durationSeconds: Number.isFinite(video.duration) ? video.duration : probe?.durationSeconds || 0,
      });
    }, 5000);
    return () => window.clearInterval(interval);
  }, [torrent.id, torrent.name, file.index, file.name, probe?.durationSeconds]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, []);

  const seekBy = useCallback((delta: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = Math.max(0, Math.min(video.duration || Infinity, video.currentTime + delta));
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      el.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }, []);

  const togglePiP = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled) {
        await video.requestPictureInPicture();
      }
    } catch {
      // ignore
    }
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      switch (e.key.toLowerCase()) {
        case ' ':
        case 'k':
          e.preventDefault();
          togglePlay();
          break;
        case 'arrowleft':
        case 'j':
          e.preventDefault();
          seekBy(-10);
          break;
        case 'arrowright':
        case 'l':
          e.preventDefault();
          seekBy(10);
          break;
        case 'm':
          e.preventDefault();
          setMuted((m) => !m);
          break;
        case 'f':
          e.preventDefault();
          toggleFullscreen();
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlay, seekBy, toggleFullscreen]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.volume = volume;
      videoRef.current.muted = muted;
      videoRef.current.playbackRate = playbackRate;
    }
  }, [volume, muted, playbackRate]);

  const handleMouseMove = () => {
    setShowControls(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (playing) setShowControls(false);
    }, 3000);
  };

  const handleLocalSubtitleUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const subFile = e.target.files?.[0];
    if (!subFile) return;
    const reader = new FileReader();
    reader.onload = () => {
      let text = String(reader.result || '');
      if (subFile.name.toLowerCase().endsWith('.srt') && !text.startsWith('WEBVTT')) {
        text = 'WEBVTT\n\n' + text.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
      }
      const blob = new Blob([text], { type: 'text/vtt' });
      const url = URL.createObjectURL(blob);
      setLocalSubUrl(url);
      setActiveSubUrl(url);
      setShowSubMenu(false);
    };
    reader.readAsText(subFile);
  };

  const effectiveDuration =
    useRemux && probe?.durationSeconds
      ? probe.durationSeconds
      : Math.max(Number.isFinite(duration) ? duration : 0, probe?.durationSeconds || 0);
  const displayTime = useRemux ? streamStartOffset + currentTime : currentTime;
  const progressPct = effectiveDuration > 0 ? Math.min(100, (displayTime / effectiveDuration) * 100) : 0;
  const bufferedPct =
    effectiveDuration > 0
      ? Math.min(100, ((useRemux ? streamStartOffset + bufferedEnd : bufferedEnd) / effectiveDuration) * 100)
      : 0;

  return (
    <div className="space-y-3">
      <div
        ref={containerRef}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => playing && setShowControls(false)}
        className="relative w-full aspect-video bg-black rounded-2xl overflow-hidden border border-white/10 shadow-2xl group select-none"
      >
      <video
        ref={videoRef}
        className={`w-full h-full object-contain cursor-pointer ${
          subFontSize === 'sm' ? 'text-sm' : subFontSize === 'lg' ? 'text-xl' : 'text-base'
        }`}
        onClick={togglePlay}
        onPlay={() => {
          setPlaying(true);
          void api.setPlaybackState(torrent.id, file.index, false).catch(() => {});
        }}
        onPause={() => {
          setPlaying(false);
          void api.setPlaybackState(torrent.id, file.index, true).catch(() => {});
        }}
        onWaiting={() => {
          if (stallTimerRef.current) window.clearTimeout(stallTimerRef.current);
          stallTimerRef.current = window.setTimeout(() => setBuffering(true), 1500);
        }}
        onPlaying={() => {
          if (stallTimerRef.current) window.clearTimeout(stallTimerRef.current);
          setBuffering(false);
          setErrorMsg(null);
        }}
        onCanPlay={() => {
          if (stallTimerRef.current) window.clearTimeout(stallTimerRef.current);
          setBuffering(false);
          if (!resumedOnce && initialPositionSeconds > 3 && videoRef.current) {
            if (useRemux) {
              setStreamStartOffset(Math.floor(initialPositionSeconds));
            } else {
              videoRef.current.currentTime = initialPositionSeconds;
            }
            setResumedOnce(true);
          }
        }}
        onTimeUpdate={() => {
          const v = videoRef.current;
          if (!v) return;
          setCurrentTime(v.currentTime);
          if (v.buffered.length > 0) {
            setBufferedEnd(v.buffered.end(v.buffered.length - 1));
          }
        }}
        onLoadedMetadata={() => {
          if (videoRef.current && Number.isFinite(videoRef.current.duration)) {
            setDuration(videoRef.current.duration);
          }
        }}
        onError={() => {
          setErrorMsg('Direct playback failed. Your browser may not support this container or codec natively.');
          setBuffering(false);
        }}
        crossOrigin="anonymous"
      >
        {activeSubUrl && <track kind="subtitles" src={activeSubUrl} default label="Subtitles" />}
      </video>

      {/* Top Status Pill */}
      <div
        className={`absolute top-4 left-4 right-4 flex items-center justify-between transition-opacity duration-300 pointer-events-none ${
          showControls ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-black/60 backdrop-blur-md border border-white/10 text-xs text-zinc-200">
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          <span className="font-medium truncate max-w-[260px]">{file.name}</span>
          <span className="text-zinc-400">•</span>
          <span className="text-blue-400 font-mono">{useRemux ? 'Lossless Remux' : 'Direct Play'}</span>
        </div>

        <div className="flex items-center gap-3 px-3 py-1.5 rounded-full bg-black/60 backdrop-blur-md border border-white/10 text-xs text-zinc-300 font-mono">
          {bufferHealth && (
            <span
              className={
                bufferHealth.state === 'STARVING'
                  ? 'text-red-400'
                  : bufferHealth.state === 'DEGRADED' || bufferHealth.state === 'RECOVERING'
                    ? 'text-amber-400'
                    : 'text-emerald-400'
              }
            >
              {bufferHealth.state} ({bufferHealth.seconds}s)
            </span>
          )}
          <span>↓ {formatSpeed(torrent.downloadSpeed)}</span>
          <span>{torrent.numPeers} peers</span>
          <span>{(file.progress * 100).toFixed(1)}%</span>
        </div>
      </div>

      {/* Non-intrusive Buffering Pill (only full center spinner before first frame) */}
      {buffering && !errorMsg && displayTime < 1 && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/30 pointer-events-none">
          <Loader2 className="w-10 h-10 text-blue-400 animate-spin mb-2" />
          <span className="text-xs font-medium text-zinc-200 tracking-wide">Starting stream…</span>
        </div>
      )}
      {buffering && !errorMsg && displayTime >= 1 && (
        <div className="absolute top-14 right-4 px-3 py-1.5 rounded-full bg-black/70 backdrop-blur-md border border-white/10 flex items-center gap-2 text-xs text-zinc-200 pointer-events-none">
          <Loader2 className="w-3.5 h-3.5 text-blue-400 animate-spin" />
          <span>Buffering…</span>
        </div>
      )}

      {errorMsg && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80 p-6 text-center">
          <AlertTriangle className="w-10 h-10 text-amber-400 mb-3" />
          <p className="text-sm text-zinc-200 max-w-md mb-4">{errorMsg}</p>
          <div className="flex gap-3">
            <button
              onClick={() => {
                setErrorMsg(null);
                videoRef.current?.load();
              }}
              className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-semibold text-white flex items-center gap-1.5 transition"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Retry
            </button>
          </div>
        </div>
      )}

      {/* Bottom Cinema Controls */}
      <div
        className={`absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent pt-12 pb-4 px-5 transition-opacity duration-300 ${
          showControls ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* Seek Bar */}
        <div
          className="relative h-1.5 bg-white/20 rounded-full mb-4 cursor-pointer group/seek hover:h-2 transition-all"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            if (effectiveDuration > 0) {
              const targetSec = ratio * effectiveDuration;
              if (useRemux) {
                setStreamStartOffset(Math.floor(targetSec));
              } else if (videoRef.current) {
                videoRef.current.currentTime = targetSec;
              }
            }
          }}
        >
          {/* Torrent file downloaded indicator */}
          <div
            className="absolute inset-y-0 left-0 bg-emerald-500/30 rounded-full"
            style={{ width: `${Math.min(100, file.progress * 100)}%` }}
          />
          {/* Media element buffered */}
          <div
            className="absolute inset-y-0 left-0 bg-white/35 rounded-full"
            style={{ width: `${bufferedPct}%` }}
          />
          {/* Current playback */}
          <div
            className="absolute inset-y-0 left-0 bg-blue-500 rounded-full"
            style={{ width: `${progressPct}%` }}
          />
          <div
            className="absolute top-1/2 -translate-y-1/2 w-3.5 h-3.5 bg-white rounded-full shadow-lg opacity-0 group-hover/seek:opacity-100 transition"
            style={{ left: `calc(${progressPct}% - 7px)` }}
          />
        </div>

        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              onClick={togglePlay}
              className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition"
              aria-label={playing ? 'Pause' : 'Play'}
            >
              {playing ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 fill-current" />}
            </button>

            <div className="flex items-center gap-2 group/vol">
              <button
                onClick={() => setMuted((m) => !m)}
                className="p-2 rounded-xl hover:bg-white/10 text-zinc-200 transition"
                aria-label="Toggle Mute"
              >
                {muted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => {
                  setVolume(Number(e.target.value));
                  setMuted(false);
                }}
                className="w-20 accent-blue-500 cursor-pointer"
              />
            </div>

            <span className="text-xs font-mono text-zinc-300 ml-2">
              {formatDuration(displayTime)} / {formatDuration(effectiveDuration)}
            </span>
          </div>

          <div className="flex items-center gap-2 relative">
            {/* Subtitles Menu */}
            <div className="relative">
              <button
                onClick={() => {
                  setShowSubMenu((s) => !s);
                  setShowSettingsMenu(false);
                }}
                className={`p-2 rounded-xl hover:bg-white/10 transition ${
                  activeSubUrl ? 'text-blue-400' : 'text-zinc-200'
                }`}
                title="Subtitles"
              >
                <Subtitles className="w-4 h-4" />
              </button>
              {showSubMenu && (
                <div className="absolute bottom-11 right-0 w-60 rounded-2xl glass-panel p-3 text-xs space-y-2 z-30">
                  <div className="font-semibold text-zinc-200 mb-1">Subtitles</div>
                  <button
                    onClick={() => {
                      setActiveSubUrl(null);
                      setShowSubMenu(false);
                    }}
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg ${
                      !activeSubUrl ? 'bg-blue-600/30 text-blue-300' : 'hover:bg-white/10 text-zinc-300'
                    }`}
                  >
                    Off
                  </button>
                  {probe?.subtitleTracks.map((st, idx) => {
                    const url = api.subtitleUrl(torrent.id, file.index, st.index);
                    return (
                      <button
                        key={st.index}
                        onClick={() => {
                          setActiveSubUrl(url);
                          setShowSubMenu(false);
                        }}
                        className={`w-full text-left px-2.5 py-1.5 rounded-lg truncate ${
                          activeSubUrl === url ? 'bg-blue-600/30 text-blue-300' : 'hover:bg-white/10 text-zinc-300'
                        }`}
                      >
                        Embedded #{idx + 1} ({st.language || st.codec})
                      </button>
                    );
                  })}
                  {sidecarSubs.map((sf) => {
                    const url = api.subtitleUrl(torrent.id, sf.index);
                    return (
                      <button
                        key={sf.index}
                        onClick={() => {
                          setActiveSubUrl(url);
                          setShowSubMenu(false);
                        }}
                        className={`w-full text-left px-2.5 py-1.5 rounded-lg truncate ${
                          activeSubUrl === url ? 'bg-blue-600/30 text-blue-300' : 'hover:bg-white/10 text-zinc-300'
                        }`}
                      >
                        {sf.name}
                      </button>
                    );
                  })}
                  {localSubUrl && (
                    <button
                      onClick={() => {
                        setActiveSubUrl(localSubUrl);
                        setShowSubMenu(false);
                      }}
                      className={`w-full text-left px-2.5 py-1.5 rounded-lg ${
                        activeSubUrl === localSubUrl ? 'bg-blue-600/30 text-blue-300' : 'hover:bg-white/10 text-zinc-300'
                      }`}
                    >
                      Uploaded Local Subtitle
                    </button>
                  )}
                  <button
                    onClick={() => subInputRef.current?.click()}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/15 text-zinc-200"
                  >
                    <Upload className="w-3.5 h-3.5" /> Upload .srt / .vtt
                  </button>
                  <input
                    ref={subInputRef}
                    type="file"
                    accept=".srt,.vtt"
                    className="hidden"
                    onChange={handleLocalSubtitleUpload}
                  />
                  <div className="pt-1 border-t border-white/10 flex items-center justify-between text-zinc-400">
                    <span>Size</span>
                    <div className="flex gap-1">
                      {(['sm', 'md', 'lg'] as const).map((sz) => (
                        <button
                          key={sz}
                          onClick={() => setSubFontSize(sz)}
                          className={`px-2 py-0.5 rounded ${subFontSize === sz ? 'bg-blue-600 text-white' : 'bg-white/5'}`}
                        >
                          {sz.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Settings Menu (Speed, Playback Mode, Audio Track) */}
            <div className="relative">
              <button
                onClick={() => {
                  setShowSettingsMenu((s) => !s);
                  setShowSubMenu(false);
                }}
                className="p-2 rounded-xl hover:bg-white/10 text-zinc-200 transition"
                title="Playback Settings"
              >
                <Settings2 className="w-4 h-4" />
              </button>
              {showSettingsMenu && (
                <div className="absolute bottom-11 right-0 w-64 rounded-2xl glass-panel p-3 text-xs space-y-3 z-30">
                  {probe && probe.audioTracks.length > 1 && (
                    <div>
                      <div className="font-semibold text-zinc-300 mb-1.5">Audio Track</div>
                      <div className="space-y-1">
                        {probe.audioTracks.map((at, idx) => (
                          <button
                            key={at.index}
                            onClick={() => {
                              setStreamStartOffset(Math.floor(displayTime));
                              setSelectedAudioIdx(idx);
                              setAudioSwitched(true);
                              setShowSettingsMenu(false);
                            }}
                            className={`w-full text-left px-2.5 py-1.5 rounded-lg ${
                              selectedAudioIdx === idx ? 'bg-blue-600/30 text-blue-300' : 'hover:bg-white/10 text-zinc-300'
                            }`}
                          >
                            Track {idx + 1}: {at.language || 'und'} ({at.codec})
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div>
                    <div className="font-semibold text-zinc-300 mb-1.5">Speed</div>
                    <div className="flex gap-1 flex-wrap">
                      {[0.5, 1, 1.25, 1.5, 2].map((rate) => (
                        <button
                          key={rate}
                          onClick={() => setPlaybackRate(rate)}
                          className={`px-2 py-1 rounded-lg ${
                            playbackRate === rate ? 'bg-blue-600 text-white' : 'bg-white/5 text-zinc-300 hover:bg-white/10'
                          }`}
                        >
                          {rate}x
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>

            <button
              onClick={togglePiP}
              className="p-2 rounded-xl hover:bg-white/10 text-zinc-200 transition"
              title="Picture-in-Picture"
            >
              <PictureInPicture2 className="w-4 h-4" />
            </button>

            <button
              onClick={toggleFullscreen}
              className="p-2 rounded-xl hover:bg-white/10 text-zinc-200 transition"
              title="Fullscreen"
            >
              {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </div>
      </div>

      {/* Audio & Subtitle Track Detection Bar */}
      <div className="rounded-2xl glass-panel px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-4 flex-1">
          {/* Audio Track Dropdown */}
          <label className="flex items-center gap-2 min-w-[210px]">
            <span className="text-zinc-400 font-medium shrink-0">Audio:</span>
            <select
              value={selectedAudioIdx}
              onChange={(e) => {
                setStreamStartOffset(Math.floor(displayTime));
                setSelectedAudioIdx(Number(e.target.value));
                setAudioSwitched(true);
              }}
              disabled={!probe || probe.audioTracks.length === 0}
              className="flex-1 px-2.5 py-1.5 rounded-xl bg-white/5 border border-white/10 text-zinc-100 focus:outline-none focus:border-blue-500 disabled:opacity-50"
            >
              {!probe || probe.audioTracks.length === 0 ? (
                <option value={0}>{probing ? 'Detecting audio tracks…' : 'Default Audio'}</option>
              ) : (
                probe.audioTracks.map((at, idx) => (
                  <option key={at.index} value={idx} className="bg-zinc-900 text-zinc-100">
                    Track {idx + 1}: {(at.language || 'und').toUpperCase()} ({at.codec}
                    {at.channels ? ` ${at.channels}ch` : ''})
                    {at.title ? ` — ${at.title}` : ''}
                  </option>
                ))
              )}
            </select>
          </label>

          {/* Subtitle Track Dropdown */}
          <label className="flex items-center gap-2 min-w-[210px]">
            <span className="text-zinc-400 font-medium shrink-0">Subtitles:</span>
            <select
              value={activeSubUrl || ''}
              onChange={(e) => setActiveSubUrl(e.target.value || null)}
              className="flex-1 px-2.5 py-1.5 rounded-xl bg-white/5 border border-white/10 text-zinc-100 focus:outline-none focus:border-blue-500"
            >
              <option value="" className="bg-zinc-900 text-zinc-100">
                Off
              </option>
              {probe?.subtitleTracks.map((st, idx) => {
                const url = api.subtitleUrl(torrent.id, file.index, st.index);
                return (
                  <option key={st.index} value={url} className="bg-zinc-900 text-zinc-100">
                    Embedded #{idx + 1}: {(st.language || 'und').toUpperCase()} ({st.codec})
                    {st.title ? ` — ${st.title}` : ''}
                  </option>
                );
              })}
              {sidecarSubs.map((sf) => {
                const url = api.subtitleUrl(torrent.id, sf.index);
                return (
                  <option key={sf.index} value={url} className="bg-zinc-900 text-zinc-100">
                    File: {sf.name}
                  </option>
                );
              })}
              {localSubUrl && (
                <option value={localSubUrl} className="bg-zinc-900 text-zinc-100">
                  Uploaded Local Subtitle
                </option>
              )}
            </select>
          </label>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => subInputRef.current?.click()}
            className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-zinc-200 flex items-center gap-1.5 transition"
          >
            <Upload className="w-3.5 h-3.5" /> Add .srt / .vtt
          </button>
          <button
            type="button"
            onClick={() => void runProbe()}
            disabled={probing}
            className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-zinc-200 flex items-center gap-1.5 transition disabled:opacity-50"
          >
            <RotateCcw className={`w-3.5 h-3.5 ${probing ? 'animate-spin' : ''}`} />
            {probing ? 'Detecting…' : 'Detect Tracks'}
          </button>
        </div>
      </div>
    </div>
  );
};
