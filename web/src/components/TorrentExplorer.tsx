import React, { useMemo, useState } from 'react';
import { Film, Music, FileText, File, Play, Download, FolderDown, Search, Star } from 'lucide-react';
import { formatBytes } from '../lib/format';
import { api } from '../lib/api';
import type { MediaType, TorrentFileInfo, TorrentSessionInfo } from '../types/api';

interface TorrentExplorerProps {
  torrent: TorrentSessionInfo;
  activeFileIndex: number | null;
  onSelectFile: (file: TorrentFileInfo) => void;
  onSaveToDownloads: (file: TorrentFileInfo) => void;
  onToggleFavorite: (file: TorrentFileInfo) => void;
}

export const TorrentExplorer: React.FC<TorrentExplorerProps> = ({
  torrent,
  activeFileIndex,
  onSelectFile,
  onSaveToDownloads,
  onToggleFavorite,
}) => {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | MediaType>('all');
  const [sortBy, setSortBy] = useState<'name' | 'size' | 'progress'>('name');

  const filteredFiles = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...torrent.files]
      .filter((f) => {
        if (filter !== 'all' && f.mediaType !== filter) return false;
        if (q && !f.path.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => {
        // Always prioritize video files slightly when sorting by name if no filter
        if (sortBy === 'size') return b.length - a.length;
        if (sortBy === 'progress') return b.progress - a.progress;
        return a.path.localeCompare(b.path);
      });
  }, [torrent.files, query, filter, sortBy]);

  const iconFor = (mt: MediaType) => {
    switch (mt) {
      case 'video':
        return <Film className="w-4 h-4 text-blue-400 shrink-0" />;
      case 'audio':
        return <Music className="w-4 h-4 text-purple-400 shrink-0" />;
      case 'subtitle':
        return <FileText className="w-4 h-4 text-emerald-400 shrink-0" />;
      default:
        return <File className="w-4 h-4 text-zinc-400 shrink-0" />;
    }
  };

  return (
    <div className="rounded-2xl glass-panel p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-zinc-100">Torrent Contents</h3>
          <p className="text-xs text-zinc-400">
            {torrent.files.length} files • {formatBytes(torrent.totalSize)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter files..."
              className="pl-8 pr-3 py-1.5 rounded-xl bg-white/5 border border-white/10 text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-blue-500/60"
            />
          </div>

          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as 'all' | MediaType)}
            className="px-2.5 py-1.5 rounded-xl bg-white/5 border border-white/10 text-xs text-zinc-200 focus:outline-none"
          >
            <option value="all">All Types</option>
            <option value="video">Video</option>
            <option value="audio">Audio</option>
            <option value="subtitle">Subtitles</option>
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'name' | 'size' | 'progress')}
            className="px-2.5 py-1.5 rounded-xl bg-white/5 border border-white/10 text-xs text-zinc-200 focus:outline-none"
          >
            <option value="name">Sort: Name</option>
            <option value="size">Sort: Size</option>
            <option value="progress">Sort: Progress</option>
          </select>
        </div>
      </div>

      <div className="divide-y divide-white/5 max-h-[380px] overflow-y-auto pr-1">
        {filteredFiles.map((file) => {
          const isActive = activeFileIndex === file.index;
          const isPlayable = file.mediaType === 'video' || file.mediaType === 'audio';
          return (
            <div
              key={file.index}
              className={`py-2.5 px-3 rounded-xl flex items-center justify-between gap-3 transition ${
                isActive ? 'bg-blue-600/15 border border-blue-500/30' : 'hover:bg-white/5'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0 flex-1">
                {iconFor(file.mediaType)}
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-zinc-100 truncate">{file.path}</div>
                  <div className="flex items-center gap-2 text-[11px] text-zinc-400 mt-0.5">
                    <span>{formatBytes(file.length)}</span>
                    <span>•</span>
                    <span>{(file.progress * 100).toFixed(1)}%</span>
                    <div className="w-16 h-1 bg-white/10 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-emerald-400 rounded-full transition-all"
                        style={{ width: `${Math.min(100, file.progress * 100)}%` }}
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {isPlayable && (
                  <button
                    onClick={() => onSelectFile(file)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 transition ${
                      isActive
                        ? 'bg-blue-600 text-white'
                        : 'bg-white/10 hover:bg-blue-600 text-zinc-200 hover:text-white'
                    }`}
                  >
                    <Play className="w-3 h-3 fill-current" />
                    {isActive ? 'Playing' : 'Stream'}
                  </button>
                )}

                <button
                  onClick={() => onToggleFavorite(file)}
                  className="p-1.5 rounded-xl bg-white/5 hover:bg-white/15 text-zinc-300 transition"
                  title="Add to Favorites"
                >
                  <Star className="w-3.5 h-3.5" />
                </button>

                <button
                  onClick={() => onSaveToDownloads(file)}
                  className="p-1.5 rounded-xl bg-white/5 hover:bg-white/15 text-zinc-300 transition"
                  title="Save to Downloads folder"
                >
                  <FolderDown className="w-3.5 h-3.5" />
                </button>

                <a
                  href={api.downloadUrl(torrent.id, file.index)}
                  download={file.name}
                  className="p-1.5 rounded-xl bg-white/5 hover:bg-white/15 text-zinc-300 transition"
                  title="Direct browser download"
                >
                  <Download className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>
          );
        })}
        {filteredFiles.length === 0 && (
          <div className="py-8 text-center text-xs text-zinc-500">No files match your filter.</div>
        )}
      </div>
    </div>
  );
};
