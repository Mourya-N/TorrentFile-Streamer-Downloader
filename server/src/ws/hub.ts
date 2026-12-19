import type { WebSocket } from 'ws';
import { logger } from '../logger.js';

export type WsEventType =
  | 'torrent:metadata'
  | 'torrent:progress'
  | 'torrent:peer'
  | 'torrent:done'
  | 'torrent:error'
  | 'torrent:removed'
  | 'stream:buffer'
  | 'stream:ready'
  | 'stream:error'
  | 'download:progress';

export interface WsMessage<T = unknown> {
  event: WsEventType;
  payload: T;
  timestamp: number;
}

export class WsHub {
  private clients = new Set<WebSocket>();

  addClient(ws: WebSocket): void {
    this.clients.add(ws);
    ws.on('close', () => {
      this.clients.delete(ws);
    });
    ws.on('error', (err) => {
      logger.debug({ err }, 'WebSocket client error');
      this.clients.delete(ws);
    });
  }

  broadcast<T>(event: WsEventType, payload: T): void {
    if (this.clients.size === 0) return;
    const msg: WsMessage<T> = {
      event,
      payload,
      timestamp: Date.now(),
    };
    const serialized = JSON.stringify(msg);
    for (const client of this.clients) {
      if (client.readyState === 1) {
        client.send(serialized);
      }
    }
  }

  get clientCount(): number {
    return this.clients.size;
  }
}
