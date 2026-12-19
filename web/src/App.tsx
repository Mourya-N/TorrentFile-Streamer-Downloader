import React, { useEffect, useState, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Home,
  PlayCircle,
  Library,
  Download,
  History,
  Settings,
  Magnet,
  Upload,
  Sparkles,
  Pause,
  Play,
  Trash2,
  Sun,
  Moon,
  HardDrive,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Film,
  Star,
} from 'lucide-react';
import { api } from './lib/api';
import { formatBytes, formatDuration, formatRelativeTime, formatSpeed } from './lib/format';
import { useWebSocketEvents, type WsEventPayload } from './hooks/useWebSocketEvents';
import { VideoPlayer } from './components/VideoPlayer';
import { TorrentExplorer } from './components/TorrentExplorer';
import { DiagnosticsDrawer } from './components/DiagnosticsDrawer';
import type {
  CacheUsageSnapshot,
  DownloadJob,
  LibraryItem,
  TorrentFileInfo,
  TorrentSessionInfo,
  WatchHistoryItem,
} from './types/api';

type NavTab = 'home' | 'stream' | 'library' | 'downloads' | 'history' | 'settings';

export function App() {
  const [tab, setTab] = useState<NavTab>('home');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [magnetInput, setMagnetInput] = useState('');
  const [ingesting, setIngesting] = useState(false);
  const [ingestError, setIngestError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const [torrents, setTorrents] = useState<TorrentSessionInfo[]>([]);
  const [activeTorrentId, setActiveTorrentId] = useState<string | null>(null);
  const [activeFileIndex, setActiveFileIndex] = useState<number | null>(null);
  const [resumePosition, setResumePosition] = useState<number>(0);

  const [history, setHistory] = useState<WatchHistoryItem[]>([]);
  const [libraryItems, setLibraryItems] = useState<LibraryItem[]>([]);
  const [downloadJobs, setDownloadJobs] = useState<DownloadJob[]>([]);
  const [downloadsInfo, setDownloadsInfo] = useState<{ downloadsDir: string; availableDiskBytes: number }>({
    downloadsDir: '',
    availableDiskBytes: 0,
  });
  const [settings, setSettings] = useState<Record<string, unknown>>({});
  const [cacheUsage, setCacheUsage] = useState<CacheUsageSnapshot | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 3500);
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const [tRes, hRes, lRes, dRes, sRes] = await Promise.all([
        api.listTorrents(),
        api.getHistory(),
        api.getLibrary(),
        api.getDownloads(),
        api.getSettings(),
      ]);
      setTorrents(tRes.torrents);
      setHistory(hRes.history);
      setLibraryItems(lRes.items);
      setDownloadJobs(dRes.downloads || []);
      setDownloadsInfo({ downloadsDir: dRes.downloadsDir, availableDiskBytes: dRes.availableDiskBytes });
      setSettings(sRes.settings);
      setCacheUsage(sRes.cacheUsage || null);
    } catch {
      // initial load retry handled by WS/navigation
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  const handleWsEvent = useCallback((msg: WsEventPayload) => {
    if (msg.event === 'torrent:metadata' || msg.event === 'torrent:done') {
      const info = msg.payload as TorrentSessionInfo;
      setTorrents((prev) => {
        const idx = prev.findIndex((t) => t.id === info.id);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = info;
          return next;
        }
        return [info, ...prev];
      });
    } else if (msg.event === 'torrent:progress') {
      const p = msg.payload as {
        id: string;
        status: TorrentSessionInfo['status'];
        progress: number;
        downloaded: number;
        downloadSpeed: number;
        uploadSpeed: number;
        numPeers: number;
        files: Array<{ index: number; downloaded: number; progress: number }>;
      };
      setTorrents((prev) =>
        prev.map((t) => {
          if (t.id !== p.id) return t;
          return {
            ...t,
            status: p.status,
            progress: p.progress,
            downloaded: p.downloaded,
            downloadSpeed: p.downloadSpeed,
            uploadSpeed: p.uploadSpeed,
            numPeers: p.numPeers,
            files: t.files.map((f) => {
              const upd = p.files.find((x) => x.index === f.index);
              return upd ? { ...f, downloaded: upd.downloaded, progress: upd.progress } : f;
            }),
          };
        })
      );
    } else if (msg.event === 'torrent:removed') {
      const { id } = msg.payload as { id: string };
      setTorrents((prev) => prev.filter((t) => t.id !== id));
    } else if (msg.event === 'download:progress') {
      const dp = msg.payload as {
        id: string;
        status: DownloadJob['status'];
        bytesTransferred: number;
        totalBytes: number;
        speedBps?: number;
        etaSeconds?: number | null;
      };
      setDownloadJobs((prev) =>
        prev.map((j) =>
          j.id === dp.id
            ? {
                ...j,
                status: dp.status,
                bytes_transferred: dp.bytesTransferred,
                speedBps: dp.speedBps,
                etaSeconds: dp.etaSeconds,
              }
            : j
        )
      );
    }
  }, []);

  useWebSocketEvents(handleWsEvent);

  const openTorrentInStream = useCallback(async (info: TorrentSessionInfo, fileIdx?: number, startSec = 0) => {
    let target = info;
    if (target.numPieces === 0) {
      const resumed = await api.resumeTorrent(target.id).catch(() => null);
      if (resumed) {
        target = resumed;
        setTorrents((prev) => prev.map((t) => (t.id === resumed.id ? resumed : t)));
      }
    }
    setActiveTorrentId(target.id);
    if (fileIdx !== undefined) {
      setActiveFileIndex(fileIdx);
    } else {
      const bestVideo =
        target.files
          .filter((f) => f.mediaType === 'video')
          .sort((a, b) => b.length - a.length)[0] || target.files[0];
      setActiveFileIndex(bestVideo ? bestVideo.index : null);
    }
    setResumePosition(startSec);
    setTab('stream');
  }, []);

  const handleIngestMagnet = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const val = magnetInput.trim();
    if (!val) {
      setIngestError('Please paste a magnet URI or 40-character infohash.');
      return;
    }
    setIngesting(true);
    setIngestError(null);
    try {
      const info = await api.addMagnet(val);
      setMagnetInput('');
      setTorrents((prev) => [info, ...prev.filter((t) => t.id !== info.id)]);
      openTorrentInStream(info);
      showToast(`Loaded "${info.name}"`);
    } catch (err) {
      setIngestError(err instanceof Error ? err.message : 'Failed to ingest magnet');
    } finally {
      setIngesting(false);
    }
  };

  const handleUploadFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.torrent')) {
      setIngestError('Only .torrent files are supported.');
      return;
    }
    setIngesting(true);
    setIngestError(null);
    try {
      const info = await api.uploadTorrent(file);
      setTorrents((prev) => [info, ...prev.filter((t) => t.id !== info.id)]);
      openTorrentInStream(info);
      showToast(`Loaded "${info.name}"`);
    } catch (err) {
      setIngestError(err instanceof Error ? err.message : 'Failed to upload .torrent file');
    } finally {
      setIngesting(false);
    }
  };

  const activeTorrent = torrents.find((t) => t.id === activeTorrentId) || null;
  const activeFile =
    activeTorrent && activeFileIndex !== null
      ? activeTorrent.files.find((f) => f.index === activeFileIndex) || null
      : null;

  const navItems: Array<{ id: NavTab; label: string; icon: React.ReactNode }> = [
    { id: 'home', label: 'Home', icon: <Home className="w-4 h-4" /> },
    { id: 'stream', label: 'Stream', icon: <PlayCircle className="w-4 h-4" /> },
    { id: 'library', label: 'Library', icon: <Library className="w-4 h-4" /> },
    { id: 'downloads', label: 'Downloads', icon: <Download className="w-4 h-4" /> },
    { id: 'history', label: 'History', icon: <History className="w-4 h-4" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4" /> },
  ];

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const f = e.dataTransfer.files?.[0];
        if (f) void handleUploadFile(f);
      }}
      className={`min-h-screen flex flex-col md:flex-row transition-colors ${
        theme === 'dark' ? 'bg-zinc-950 text-zinc-100' : 'bg-zinc-50 text-zinc-900'
      }`}
    >
      {/* Drag-and-drop overlay */}
      {dragging && (
        <div className="fixed inset-0 z-50 bg-blue-600/20 backdrop-blur-md border-2 border-dashed border-blue-400 flex items-center justify-center pointer-events-none">
          <div className="px-8 py-6 rounded-3xl glass-panel text-center">
            <Upload className="w-10 h-10 text-blue-400 mx-auto mb-2" />
            <p className="text-base font-semibold">Drop .torrent file to start streaming</p>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            className="fixed bottom-6 right-6 z-50 px-4 py-3 rounded-2xl glass-panel flex items-center gap-2.5 text-xs font-medium text-emerald-300"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{toast}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Sidebar Navigation */}
      <aside
        className={`w-full md:w-60 shrink-0 border-b md:border-b-0 md:border-r p-4 flex flex-col justify-between ${
          theme === 'dark' ? 'bg-zinc-950/80 border-white/10' : 'bg-white border-zinc-200'
        }`}
      >
        <div>
          <div className="flex items-center gap-2.5 px-2 py-2 mb-6">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center shadow-lg shadow-blue-500/25">
              <Sparkles className="w-4 h-4 text-white" />
            </div>
            <div>
              <div className="text-sm font-bold tracking-tight">Veloce</div>
              <div className="text-[10px] text-zinc-400 uppercase tracking-widest">Local Cinema</div>
            </div>
          </div>

          <nav className="flex md:flex-col gap-1 overflow-x-auto">
            {navItems.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setTab(item.id)}
                  className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-medium transition whitespace-nowrap ${
                    active
                      ? 'bg-blue-600 text-white shadow-md shadow-blue-600/20'
                      : theme === 'dark'
                        ? 'text-zinc-400 hover:text-zinc-100 hover:bg-white/5'
                        : 'text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                  {item.id === 'downloads' && torrents.filter((t) => t.status === 'downloading').length > 0 && (
                    <span className="ml-auto px-1.5 py-0.5 rounded-full bg-white/20 text-[10px]">
                      {torrents.filter((t) => t.status === 'downloading').length}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="hidden md:flex items-center justify-between pt-4 border-t border-white/10">
          <span className="text-[11px] text-zinc-500 font-mono">127.0.0.1:4000</span>
          <button
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            className="p-2 rounded-xl hover:bg-white/10 text-zinc-400 transition"
            title="Toggle theme"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 p-5 md:p-8 overflow-y-auto max-w-7xl w-full mx-auto">
        {tab === 'home' && (
          <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="space-y-8">
            {/* Hero Magnet / Torrent Ingestion */}
            <div className="rounded-3xl glass-panel p-6 md:p-8 bg-gradient-to-br from-blue-950/30 via-zinc-900/80 to-indigo-950/20">
              <h1 className="text-2xl md:text-3xl font-bold tracking-tight mb-2">
                Stream Torrents Instantly
              </h1>
              <p className="text-sm text-zinc-400 mb-6 max-w-2xl">
                Paste a magnet link, enter an infohash, or drop a <code className="text-zinc-200">.torrent</code> file.
                Playback begins as soon as the first pieces arrive.
              </p>

              <form onSubmit={handleIngestMagnet} className="flex flex-col sm:flex-row gap-3">
                <div className="relative flex-1">
                  <Magnet className="w-4 h-4 text-zinc-400 absolute left-4 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={magnetInput}
                    onChange={(e) => setMagnetInput(e.target.value)}
                    placeholder="magnet:?xt=urn:btih:... or 40-char infohash"
                    className="w-full pl-11 pr-4 py-3.5 rounded-2xl bg-black/40 border border-white/10 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-blue-500 transition"
                  />
                </div>
                <button
                  type="submit"
                  disabled={ingesting}
                  className="px-6 py-3.5 rounded-2xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-sm font-semibold text-white flex items-center justify-center gap-2 shadow-lg shadow-blue-600/25 transition"
                >
                  {ingesting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4 fill-current" />}
                  {ingesting ? 'Fetching Metadata…' : 'Stream Now'}
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={ingesting}
                  className="px-5 py-3.5 rounded-2xl bg-white/10 hover:bg-white/15 text-sm font-medium text-zinc-200 flex items-center justify-center gap-2 transition"
                >
                  <Upload className="w-4 h-4" /> .torrent
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".torrent"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleUploadFile(f);
                  }}
                />
              </form>

              {ingestError && (
                <div className="mt-4 px-4 py-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-300 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{ingestError}</span>
                </div>
              )}
            </div>

            {/* Continue Watching */}
            {history.length > 0 && (
              <section className="space-y-3">
                <h2 className="text-sm font-semibold text-zinc-300 uppercase tracking-wider">Continue Watching</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {history.slice(0, 6).map((h) => {
                    const matching = torrents.find((t) => t.id === h.torrent_id);
                    return (
                      <button
                        key={`${h.torrent_id}-${h.file_index}`}
                        onClick={async () => {
                          const t = matching || (await api.resumeTorrent(h.torrent_id).catch(() => null));
                          if (t) openTorrentInStream(t, h.file_index, h.position_seconds);
                          else showToast('Torrent session unavailable');
                        }}
                        className="text-left rounded-2xl glass-panel p-4 hover:border-blue-500/40 transition group"
                      >
                        <div className="flex items-center justify-between mb-2">
                          <Film className="w-5 h-5 text-blue-400" />
                          <span className="text-[11px] text-zinc-500">{formatRelativeTime(h.last_watched_at)}</span>
                        </div>
                        <div className="text-sm font-semibold truncate group-hover:text-blue-400 transition">
                          {h.file_name}
                        </div>
                        <div className="text-xs text-zinc-400 truncate mt-0.5">{h.torrent_name}</div>
                        <div className="mt-3 h-1 bg-white/10 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-blue-500 rounded-full"
                            style={{
                              width: `${
                                h.duration_seconds > 0
                                  ? Math.min(100, (h.position_seconds / h.duration_seconds) * 100)
                                  : 0
                              }%`,
                            }}
                          />
                        </div>
                        <div className="text-[11px] text-zinc-400 mt-1.5 font-mono">
                          {formatDuration(h.position_seconds)} / {formatDuration(h.duration_seconds)}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Active & Recent Torrents */}
            <section className="space-y-3">
              <h2 className="text-sm font-semibold text-zinc-300 uppercase tracking-wider">Active & Recent Torrents</h2>
              {torrents.length === 0 ? (
                <div className="rounded-2xl glass-panel p-8 text-center text-sm text-zinc-500">
                  No torrents yet. Paste a magnet link or drop a .torrent file above to begin.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {torrents.map((t) => (
                    <div key={t.id} className="rounded-2xl glass-panel p-4 flex flex-col justify-between gap-4">
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-sm font-semibold truncate">{t.name}</h3>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-white/10 text-zinc-300 shrink-0">
                            {t.status}
                          </span>
                        </div>
                        <div className="text-xs text-zinc-400 mt-1 flex items-center gap-3 font-mono">
                          <span>{formatBytes(t.totalSize)}</span>
                          <span>•</span>
                          <span>{t.numPeers} peers</span>
                          <span>•</span>
                          <span>↓ {formatSpeed(t.downloadSpeed)}</span>
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="h-1.5 bg-white/10 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-blue-500 to-emerald-400 transition-all"
                            style={{ width: `${Math.min(100, t.progress * 100)}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <button
                            onClick={() => openTorrentInStream(t)}
                            className="px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white flex items-center gap-1.5 transition"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" /> Open Stream
                          </button>
                          <div className="flex items-center gap-1.5">
                            {t.status === 'paused' ? (
                              <button
                                onClick={() => void api.resumeTorrent(t.id).then(refreshAll)}
                                className="p-2 rounded-xl bg-white/5 hover:bg-white/15 text-zinc-300"
                                title="Resume"
                              >
                                <Play className="w-3.5 h-3.5" />
                              </button>
                            ) : (
                              <button
                                onClick={() => void api.pauseTorrent(t.id).then(refreshAll)}
                                className="p-2 rounded-xl bg-white/5 hover:bg-white/15 text-zinc-300"
                                title="Pause"
                              >
                                <Pause className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              onClick={() => void api.removeTorrent(t.id, false).then(refreshAll)}
                              className="p-2 rounded-xl bg-white/5 hover:bg-red-500/20 text-zinc-300 hover:text-red-300"
                              title="Remove session"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </motion.div>
        )}

        {tab === 'stream' && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-6">
            {!activeTorrent ? (
              <div className="rounded-3xl glass-panel p-12 text-center space-y-3">
                <PlayCircle className="w-12 h-12 text-zinc-500 mx-auto" />
                <h2 className="text-lg font-semibold">No Active Stream Selected</h2>
                <p className="text-sm text-zinc-400">Select a torrent from Home or Library to start streaming.</p>
                <button
                  onClick={() => setTab('home')}
                  className="px-5 py-2.5 rounded-xl bg-blue-600 text-xs font-semibold text-white"
                >
                  Go to Home
                </button>
              </div>
            ) : (
              <>
                {activeFile && (
                  <VideoPlayer
                    torrent={activeTorrent}
                    file={activeFile}
                    initialPositionSeconds={resumePosition}
                  />
                )}

                <div className="flex flex-wrap items-center justify-between gap-4 px-1">
                  <div>
                    <h2 className="text-lg font-bold tracking-tight">{activeTorrent.name}</h2>
                    <p className="text-xs text-zinc-400 font-mono">
                      InfoHash: {activeTorrent.id} • {activeTorrent.numPeers} peers • ↓{' '}
                      {formatSpeed(activeTorrent.downloadSpeed)}
                    </p>
                  </div>
                </div>

                <TorrentExplorer
                  torrent={activeTorrent}
                  activeFileIndex={activeFileIndex}
                  onSelectFile={(f: TorrentFileInfo) => {
                    setActiveFileIndex(f.index);
                    setResumePosition(0);
                  }}
                  onSaveToDownloads={async (f) => {
                    try {
                      const res = await api.saveToDownloads(activeTorrent.id, f.index);
                      showToast(`Saving "${res.fileName}" to Downloads`);
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : 'Save failed');
                    }
                  }}
                  onToggleFavorite={async (f) => {
                    await api.toggleFavorite({
                      torrentId: activeTorrent.id,
                      fileIndex: f.index,
                      title: f.name,
                      mediaType: f.mediaType,
                      isFavorite: true,
                    });
                    showToast(`Added "${f.name}" to Favorites`);
                    void refreshAll();
                  }}
                />

                <DiagnosticsDrawer torrentId={activeTorrent.id} />
              </>
            )}
          </motion.div>
        )}

        {tab === 'library' && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-6">
            <h1 className="text-xl font-bold">Media Library & Favorites</h1>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {libraryItems.map((item) => (
                <div key={item.id} className="rounded-2xl glass-panel p-4 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-amber-400 text-xs mb-1">
                      <Star className="w-3.5 h-3.5 fill-current" /> Favorite
                    </div>
                    <div className="text-sm font-semibold truncate">{item.title}</div>
                    <div className="text-xs text-zinc-400 font-mono truncate">{item.torrent_id}</div>
                  </div>
                  <button
                    onClick={async () => {
                      const t =
                        torrents.find((x) => x.id === item.torrent_id) ||
                        (await api.resumeTorrent(item.torrent_id).catch(() => null));
                      if (t) openTorrentInStream(t, item.file_index);
                    }}
                    className="px-3 py-1.5 rounded-xl bg-blue-600 text-xs font-semibold text-white shrink-0"
                  >
                    Play
                  </button>
                </div>
              ))}
              {libraryItems.length === 0 && (
                <div className="col-span-full rounded-2xl glass-panel p-8 text-center text-sm text-zinc-500">
                  Star any video or audio file in the Torrent Explorer to save it here.
                </div>
              )}
            </div>
          </motion.div>
        )}

        {tab === 'downloads' && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <h1 className="text-xl font-bold">Download Manager</h1>
              <div className="flex items-center gap-2 text-xs text-zinc-400 font-mono px-3 py-1.5 rounded-xl glass-panel">
                <HardDrive className="w-4 h-4 text-blue-400" />
                <span>Free: {formatBytes(downloadsInfo.availableDiskBytes)}</span>
              </div>
            </div>

            {downloadJobs.length > 0 && (
              <div className="space-y-3">
                <h2 className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">Saved File Queue</h2>
                {downloadJobs.map((job) => {
                  const pct = job.total_bytes > 0 ? Math.min(100, (job.bytes_transferred / job.total_bytes) * 100) : 0;
                  return (
                    <div key={job.id} className="rounded-2xl glass-panel p-4 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold truncate">{job.file_name}</span>
                        <span className="text-xs font-mono text-zinc-400 shrink-0">
                          {job.status} • {formatBytes(job.bytes_transferred)} / {formatBytes(job.total_bytes)} ({pct.toFixed(1)}%)
                        </span>
                      </div>
                      <div className="h-1.5 bg-white/10 rounded-full overflow-hidden">
                        <div className="h-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
                      </div>
                      <div className="flex items-center justify-between text-xs text-zinc-400 font-mono">
                        <span>
                          {job.speedBps ? `↓ ${formatSpeed(job.speedBps)}` : '—'}
                          {job.etaSeconds ? ` • ETA ${formatDuration(job.etaSeconds)}` : ''}
                        </span>
                        <div className="flex gap-3">
                          {job.status === 'downloading' && (
                            <button onClick={() => void api.pauseDownload(job.id).then(refreshAll)} className="text-amber-400">
                              Pause
                            </button>
                          )}
                          {(job.status === 'paused' || job.status === 'error') && (
                            <button onClick={() => void api.resumeDownload(job.id).then(refreshAll)} className="text-blue-400">
                              Resume
                            </button>
                          )}
                          {job.status !== 'completed' && job.status !== 'cancelled' && (
                            <button onClick={() => void api.cancelDownload(job.id).then(refreshAll)} className="text-red-400">
                              Cancel
                            </button>
                          )}
                          <button onClick={() => void api.removeDownload(job.id).then(refreshAll)} className="text-zinc-400">
                            Remove
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="space-y-3">
              <h2 className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">Torrent Sessions</h2>
              {torrents.map((t) => (
                <div key={t.id} className="rounded-2xl glass-panel p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold truncate">{t.name}</span>
                    <span className="text-xs font-mono text-zinc-400">
                      {formatBytes(t.downloaded)} / {formatBytes(t.totalSize)} ({(t.progress * 100).toFixed(1)}%)
                    </span>
                  </div>
                  <div className="h-1.5 bg-white/10 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-500 transition-all"
                      style={{ width: `${Math.min(100, t.progress * 100)}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-xs text-zinc-400 font-mono">
                    <span>
                      ↓ {formatSpeed(t.downloadSpeed)} • ↑ {formatSpeed(t.uploadSpeed)} • {t.numPeers} peers
                    </span>
                    <div className="flex gap-2">
                      {t.status === 'paused' ? (
                        <button onClick={() => void api.resumeTorrent(t.id).then(refreshAll)} className="text-blue-400">
                          Resume
                        </button>
                      ) : (
                        <button onClick={() => void api.pauseTorrent(t.id).then(refreshAll)} className="text-amber-400">
                          Pause
                        </button>
                      )}
                      <button
                        onClick={() => void api.removeTorrent(t.id, true).then(refreshAll)}
                        className="text-red-400"
                      >
                        Remove & Delete Cache
                      </button>
                    </div>
                  </div>
                </div>
              ))}
              {torrents.length === 0 && (
                <div className="rounded-2xl glass-panel p-8 text-center text-sm text-zinc-500">
                  No active or recent downloads.
                </div>
              )}
            </div>
          </motion.div>
        )}

        {tab === 'history' && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-6">
            <div className="flex items-center justify-between">
              <h1 className="text-xl font-bold">Watch History</h1>
              {history.length > 0 && (
                <button
                  onClick={() => void api.clearHistory().then(refreshAll)}
                  className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-red-500/20 text-xs text-zinc-300"
                >
                  Clear History
                </button>
              )}
            </div>
            <div className="space-y-2">
              {history.map((h) => (
                <div key={h.id} className="rounded-2xl glass-panel p-4 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">{h.file_name}</div>
                    <div className="text-xs text-zinc-400 truncate">
                      {h.torrent_name} • {formatDuration(h.position_seconds)} / {formatDuration(h.duration_seconds)}
                    </div>
                  </div>
                  <span className="text-xs text-zinc-500 shrink-0">{formatRelativeTime(h.last_watched_at)}</span>
                </div>
              ))}
              {history.length === 0 && (
                <div className="rounded-2xl glass-panel p-8 text-center text-sm text-zinc-500">
                  Your watch history will appear here once you stream a video.
                </div>
              )}
            </div>
          </motion.div>
        )}

        {tab === 'settings' && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-6 max-w-2xl">
            <h1 className="text-xl font-bold">Settings & Storage</h1>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setSavingSettings(true);
                try {
                  await api.updateSettings({
                    downloadsDir: String(settings.downloadsDir || ''),
                    maxCacheSizeBytes: Number(settings.maxCacheSizeBytes) || 20 * 1024 * 1024 * 1024,
                    maxActiveTorrents: Number(settings.maxActiveTorrents) || 5,
                    maxConnectionsPerTorrent: Number(settings.maxConnectionsPerTorrent) || 120,
                    startupBufferBytes: Number(settings.startupBufferBytes) || 16 * 1024 * 1024,
                    lookAheadBytes: Number(settings.lookAheadBytes) || 96 * 1024 * 1024,
                    preferHardwareAccel: Boolean(settings.preferHardwareAccel),
                  });
                  showToast('Settings saved & applied live');
                  void refreshAll();
                } catch (err) {
                  showToast(err instanceof Error ? err.message : 'Failed to save settings');
                } finally {
                  setSavingSettings(false);
                }
              }}
              className="rounded-2xl glass-panel p-6 space-y-4 text-xs"
            >
              <div>
                <label className="block text-zinc-400 mb-1">Downloads Directory</label>
                <input
                  type="text"
                  value={String(settings.downloadsDir || '')}
                  onChange={(e) => setSettings((s) => ({ ...s, downloadsDir: e.target.value }))}
                  className="w-full font-mono text-zinc-200 bg-black/30 border border-white/10 px-3 py-2 rounded-xl focus:outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <div className="text-zinc-400 mb-1">Streaming Cache Directory</div>
                <div className="font-mono text-zinc-300 bg-black/30 px-3 py-2 rounded-xl">
                  {String(settings.cacheDir || '')}
                </div>
                {cacheUsage && (
                  <div className="mt-2 space-y-1">
                    <div className="flex justify-between text-zinc-400 font-mono">
                      <span>Cache Usage: {formatBytes(cacheUsage.usedBytes)} / {formatBytes(cacheUsage.maxBytes)}</span>
                      <span>{cacheUsage.utilizationPct}%</span>
                    </div>
                    <div className="h-1.5 bg-white/10 rounded-full overflow-hidden">
                      <div className="h-full bg-blue-500" style={{ width: `${Math.min(100, cacheUsage.utilizationPct)}%` }} />
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-zinc-400 mb-1">Max Cache Size (GB)</label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={Math.round((Number(settings.maxCacheSizeBytes) || 20 * 1024 * 1024 * 1024) / (1024 * 1024 * 1024))}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, maxCacheSizeBytes: Math.max(1, Number(e.target.value)) * 1024 * 1024 * 1024 }))
                    }
                    className="w-full font-mono text-zinc-200 bg-black/30 border border-white/10 px-3 py-2 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-zinc-400 mb-1">Max Active Torrents</label>
                  <input
                    type="number"
                    min={1}
                    max={25}
                    value={Number(settings.maxActiveTorrents) || 5}
                    onChange={(e) => setSettings((s) => ({ ...s, maxActiveTorrents: Number(e.target.value) }))}
                    className="w-full font-mono text-zinc-200 bg-black/30 border border-white/10 px-3 py-2 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-zinc-400 mb-1">Max Connections / Torrent</label>
                  <input
                    type="number"
                    min={10}
                    max={300}
                    value={Number(settings.maxConnectionsPerTorrent) || 120}
                    onChange={(e) => setSettings((s) => ({ ...s, maxConnectionsPerTorrent: Number(e.target.value) }))}
                    className="w-full font-mono text-zinc-200 bg-black/30 border border-white/10 px-3 py-2 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-zinc-400 mb-1">Look-Ahead Window (MB)</label>
                  <input
                    type="number"
                    min={4}
                    max={256}
                    value={Math.round((Number(settings.lookAheadBytes) || 96 * 1024 * 1024) / (1024 * 1024))}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, lookAheadBytes: Math.max(4, Number(e.target.value)) * 1024 * 1024 }))
                    }
                    className="w-full font-mono text-zinc-200 bg-black/30 border border-white/10 px-3 py-2 rounded-xl"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2.5 text-zinc-200 pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.preferHardwareAccel)}
                  onChange={(e) => setSettings((s) => ({ ...s, preferHardwareAccel: e.target.checked }))}
                  className="accent-blue-500"
                />
                <span>Prefer Apple Silicon Hardware Acceleration (VideoToolbox)</span>
              </label>

              <div className="pt-3 border-t border-white/10 flex flex-wrap gap-3">
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold transition disabled:opacity-50"
                >
                  {savingSettings ? 'Saving…' : 'Save Settings'}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await api.cleanupCache();
                    showToast('Streaming cache cleaned');
                    void refreshAll();
                  }}
                  className="px-4 py-2 rounded-xl bg-red-500/20 hover:bg-red-500/30 text-red-300 font-semibold transition"
                >
                  Clear Streaming Cache
                </button>
              </div>
            </form>
          </motion.div>
        )}
      </main>
    </div>
  );
}

export default App;
