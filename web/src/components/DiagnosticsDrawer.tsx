import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Activity, Users, Cpu } from 'lucide-react';
import { api } from '../lib/api';
import { formatBytes, formatSpeed } from '../lib/format';
import type { PerformanceSnapshot, TorrentStatsResponse } from '../types/api';

interface DiagnosticsDrawerProps {
  torrentId: string;
}

export const DiagnosticsDrawer: React.FC<DiagnosticsDrawerProps> = ({ torrentId }) => {
  const [open, setOpen] = useState(false);
  const [stats, setStats] = useState<TorrentStatsResponse | null>(null);
  const [metrics, setMetrics] = useState<PerformanceSnapshot | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const load = () => {
      api.getStats(torrentId).then((s) => active && setStats(s)).catch(() => {});
      api.getMetrics().then((m) => active && setMetrics(m)).catch(() => {});
    };
    load();
    const id = window.setInterval(load, 2000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [open, torrentId]);

  const completedSet = new Set(stats?.bitfield?.completedPieces || []);
  const totalPieces = stats?.bitfield?.totalPieces || 0;
  // Downsample piece bar to 80 buckets for clean rendering
  const buckets = 80;
  const bucketStates = Array.from({ length: totalPieces > 0 ? buckets : 0 }, (_, b) => {
    const start = Math.floor((b / buckets) * totalPieces);
    const end = Math.max(start + 1, Math.floor(((b + 1) / buckets) * totalPieces));
    let done = 0;
    for (let p = start; p < end; p++) {
      if (completedSet.has(p)) done++;
    }
    return done / (end - start);
  });

  return (
    <div className="rounded-2xl glass-panel overflow-hidden">
      <button
        onClick={() => setOpen((o) => !o)}
        className="w-full px-4 py-3 flex items-center justify-between text-xs font-medium text-zinc-300 hover:bg-white/5 transition"
      >
        <span className="flex items-center gap-2">
          <Activity className="w-4 h-4 text-blue-400" />
          Swarm & Streaming Diagnostics
        </span>
        {open ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
      </button>

      {open && (
        <div className="px-4 pb-4 pt-1 space-y-4 border-t border-white/10 text-xs">
          {/* Piece Availability Map */}
          {totalPieces > 0 && (
            <div>
              <div className="flex justify-between text-zinc-400 mb-1.5">
                <span>Piece Availability Map ({completedSet.size}/{totalPieces} pieces)</span>
                <span>Piece size: {formatBytes(stats?.bitfield?.pieceLength || 0)}</span>
              </div>
              <div className="flex gap-0.5 h-3 rounded-lg overflow-hidden bg-white/5 p-0.5">
                {bucketStates.map((ratio, idx) => (
                  <div
                    key={idx}
                    className="flex-1 rounded-[2px] transition-colors"
                    style={{
                      backgroundColor:
                        ratio === 1
                          ? 'rgb(52, 211, 153)'
                          : ratio > 0
                            ? 'rgba(59, 130, 246, 0.7)'
                            : 'rgba(255, 255, 255, 0.06)',
                    }}
                  />
                ))}
              </div>
            </div>
          )}

          {/* Performance Telemetry */}
          {metrics && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="p-2.5 rounded-xl bg-white/5">
                <div className="text-zinc-400 flex items-center gap-1">
                  <Cpu className="w-3 h-3" /> Memory RSS
                </div>
                <div className="text-zinc-100 font-mono font-semibold mt-0.5">{metrics.memoryRssMb} MB</div>
              </div>
              <div className="p-2.5 rounded-xl bg-white/5">
                <div className="text-zinc-400">Time to Metadata</div>
                <div className="text-zinc-100 font-mono font-semibold mt-0.5">
                  {metrics.avgTimeToMetadataMs !== null ? `${metrics.avgTimeToMetadataMs} ms` : '—'}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-white/5">
                <div className="text-zinc-400">Time to First Byte</div>
                <div className="text-zinc-100 font-mono font-semibold mt-0.5">
                  {metrics.avgTimeToFirstByteMs !== null ? `${metrics.avgTimeToFirstByteMs} ms` : '—'}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-white/5">
                <div className="text-zinc-400">Avg Seek Latency</div>
                <div className="text-zinc-100 font-mono font-semibold mt-0.5">
                  {metrics.avgSeekLatencyMs !== null ? `${metrics.avgSeekLatencyMs} ms` : '—'}
                </div>
              </div>
            </div>
          )}

          {/* Connected Peers */}
          <div>
            <div className="text-zinc-400 flex items-center gap-1.5 mb-2">
              <Users className="w-3.5 h-3.5" /> Connected Peers ({stats?.peers.length ?? 0})
            </div>
            <div className="max-h-36 overflow-y-auto space-y-1">
              {stats?.peers.map((p) => (
                <div key={p.id} className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-white/5 font-mono text-[11px]">
                  <span className="text-zinc-200 truncate max-w-[180px]">
                    {p.address}:{p.port}
                  </span>
                  <span className="text-zinc-400 truncate max-w-[120px]">{p.client || 'BitTorrent'}</span>
                  <span className="text-emerald-400">↓ {formatSpeed(p.downloadSpeed)}</span>
                </div>
              ))}
              {(!stats || stats.peers.length === 0) && (
                <div className="text-zinc-500 py-2">No active peer wires connected yet.</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
