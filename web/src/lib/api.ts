import type {
  CacheUsageSnapshot,
  DownloadJob,
  LibraryItem,
  MediaProbeResult,
  PerformanceSnapshot,
  TorrentSessionInfo,
  TorrentStatsResponse,
  WatchHistoryItem,
} from '../types/api';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  addMagnet(magnet: string): Promise<TorrentSessionInfo> {
    return request('/api/v1/torrents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ magnet }),
    });
  },

  uploadTorrent(file: File): Promise<TorrentSessionInfo> {
    const form = new FormData();
    form.append('file', file);
    return request('/api/v1/torrents/upload', {
      method: 'POST',
      body: form,
    });
  },

  listTorrents(): Promise<{ torrents: TorrentSessionInfo[] }> {
    return request('/api/v1/torrents');
  },

  getTorrent(id: string): Promise<TorrentSessionInfo> {
    return request(`/api/v1/torrents/${encodeURIComponent(id)}`);
  },

  pauseTorrent(id: string): Promise<void> {
    return request(`/api/v1/torrents/${encodeURIComponent(id)}/pause`, { method: 'POST' });
  },

  resumeTorrent(id: string): Promise<TorrentSessionInfo> {
    return request(`/api/v1/torrents/${encodeURIComponent(id)}/resume`, { method: 'POST' });
  },

  removeTorrent(id: string, deleteData = false): Promise<void> {
    return request(`/api/v1/torrents/${encodeURIComponent(id)}?deleteData=${deleteData}`, {
      method: 'DELETE',
    });
  },

  getStats(id: string): Promise<TorrentStatsResponse> {
    return request(`/api/v1/torrents/${encodeURIComponent(id)}/stats`);
  },

  probeFile(torrentId: string, fileIndex: number): Promise<MediaProbeResult> {
    return request(`/api/v1/torrents/${encodeURIComponent(torrentId)}/probe/${fileIndex}`);
  },

  saveToDownloads(torrentId: string, fileIndex: number): Promise<{ downloadId: string; destinationPath: string; fileName: string }> {
    return request(`/api/v1/torrents/${encodeURIComponent(torrentId)}/save/${fileIndex}`, { method: 'POST' });
  },

  getLibrary(): Promise<{ items: LibraryItem[]; torrents: Array<{ id: string; name: string; total_size: number; progress: number; status: string; added_at: number }> }> {
    return request('/api/v1/library');
  },

  toggleFavorite(payload: { torrentId: string; fileIndex: number; title: string; mediaType: string; isFavorite: boolean }): Promise<void> {
    return request('/api/v1/library/favorite', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  getHistory(): Promise<{ history: WatchHistoryItem[] }> {
    return request('/api/v1/history');
  },

  saveProgress(payload: {
    torrentId: string;
    fileIndex: number;
    fileName: string;
    torrentName: string;
    positionSeconds: number;
    durationSeconds: number;
  }): Promise<void> {
    return request('/api/v1/history/progress', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  clearHistory(): Promise<void> {
    return request('/api/v1/history', { method: 'DELETE' });
  },

  getDownloads(): Promise<{ downloads: DownloadJob[]; downloadsDir: string; availableDiskBytes: number }> {
    return request('/api/v1/downloads');
  },

  pauseDownload(id: string): Promise<void> {
    return request(`/api/v1/downloads/${encodeURIComponent(id)}/pause`, { method: 'POST' });
  },

  resumeDownload(id: string): Promise<DownloadJob> {
    return request(`/api/v1/downloads/${encodeURIComponent(id)}/resume`, { method: 'POST' });
  },

  cancelDownload(id: string): Promise<void> {
    return request(`/api/v1/downloads/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
  },

  removeDownload(id: string): Promise<void> {
    return request(`/api/v1/downloads/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  setPlaybackState(torrentId: string, fileIndex: number, paused: boolean): Promise<void> {
    return request(`/api/v1/torrents/${encodeURIComponent(torrentId)}/playback-state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileIndex, paused }),
    });
  },

  getSettings(): Promise<{ settings: Record<string, unknown>; cacheUsage?: CacheUsageSnapshot; availableCacheDiskBytes: number }> {
    return request('/api/v1/settings');
  },

  updateSettings(patch: Record<string, unknown>): Promise<void> {
    return request('/api/v1/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  },

  cleanupCache(): Promise<{ ok: boolean }> {
    return request('/api/v1/settings/cleanup-cache', { method: 'POST' });
  },

  getMetrics(): Promise<PerformanceSnapshot> {
    return request('/api/v1/metrics');
  },

  streamUrl(torrentId: string, fileIndex: number): string {
    return `/api/v1/torrents/${encodeURIComponent(torrentId)}/stream/${fileIndex}`;
  },

  remuxUrl(torrentId: string, fileIndex: number, audioIdx: number, startSec = 0, videoCodec?: string, transcode = false): string {
    const startParam = startSec > 0 ? `&start=${Math.floor(startSec)}` : '';
    const codecParam = videoCodec ? `&videoCodec=${encodeURIComponent(videoCodec)}` : '';
    const transcodeParam = transcode ? '&transcode=true' : '';
    return `/api/v1/torrents/${encodeURIComponent(torrentId)}/remux/${fileIndex}?audio=${audioIdx}${startParam}${codecParam}${transcodeParam}`;
  },

  downloadUrl(torrentId: string, fileIndex: number): string {
    return `/api/v1/torrents/${encodeURIComponent(torrentId)}/download/${fileIndex}`;
  },

  subtitleUrl(torrentId: string, fileIndex: number, streamIndex?: number): string {
    const q = streamIndex !== undefined ? `?streamIndex=${streamIndex}` : '';
    return `/api/v1/torrents/${encodeURIComponent(torrentId)}/subtitles/${fileIndex}${q}`;
  },
};
