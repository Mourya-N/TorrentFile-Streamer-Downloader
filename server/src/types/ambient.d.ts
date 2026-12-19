declare module 'webtorrent' {
  import type { EventEmitter } from 'node:events';

  export interface TorrentFile {
    name: string;
    path: string;
    length: number;
    offset: number;
    downloaded: number;
    progress: number;
    select(): void;
    deselect(): void;
    createReadStream(opts?: { start?: number; end?: number }): NodeJS.ReadableStream;
  }

  export interface Torrent extends EventEmitter {
    infoHash: string;
    name: string;
    magnetURI: string;
    length: number;
    downloaded: number;
    uploaded: number;
    progress: number;
    downloadSpeed: number;
    uploadSpeed: number;
    numPeers: number;
    pieceLength: number;
    pieces: unknown[];
    bitfield?: { get(index: number): boolean };
    announce: string[];
    files: TorrentFile[];
    path: string;
    ready: boolean;
    done: boolean;
    paused: boolean;
    pause(): void;
    resume(): void;
    select(start: number, end: number, priority?: number, notify?: () => void): void;
    deselect(start: number, end: number, priority?: number): void;
    critical(start: number, end: number): void;
    destroy(opts?: { destroyStore?: boolean }, cb?: () => void): void;
  }

  export interface Instance extends EventEmitter {
    torrents: Torrent[];
    add(
      torrentId: string | Buffer,
      opts?: { path?: string; destroyStoreOnDestroy?: boolean }
    ): Torrent;
    get(torrentId: string): Promise<Torrent | null> | Torrent | null;
    remove(torrentId: string, opts?: { destroyStore?: boolean }): void;
    destroy(cb?: () => void): void;
  }

  interface WebTorrentConstructor {
    new (opts?: {
      maxConns?: number;
      dht?: boolean;
      lsd?: boolean;
      tracker?: boolean;
      webSeeds?: boolean;
    }): Instance;
  }

  const WebTorrent: WebTorrentConstructor;
  export default WebTorrent;
}

declare module 'parse-torrent' {
  export interface ParsedTorrent {
    infoHash?: string;
    name?: string;
    announce?: string[];
  }
  export default function parseTorrent(torrentId: string | Buffer): Promise<ParsedTorrent> | ParsedTorrent;
}

declare module 'ws' {
  import type { EventEmitter } from 'node:events';
  export interface WebSocket extends EventEmitter {
    readyState: number;
    send(data: string | Buffer): void;
    close(): void;
  }
}
