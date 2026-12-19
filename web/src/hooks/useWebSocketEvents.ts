import { useEffect, useRef } from 'react';

export interface WsEventPayload {
  event: string;
  payload: unknown;
  timestamp: number;
}

export function useWebSocketEvents(onEvent: (msg: WsEventPayload) => void): void {
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;

  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | undefined;
    let closedByEffect = false;

    const connect = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(ev.data) as WsEventPayload;
          handlerRef.current(parsed);
        } catch {
          // ignore malformed messages
        }
      };
      ws.onclose = () => {
        if (!closedByEffect) {
          reconnectTimer = window.setTimeout(connect, 2000);
        }
      };
    };

    connect();
    return () => {
      closedByEffect = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, []);
}
