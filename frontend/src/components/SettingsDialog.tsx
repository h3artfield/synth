import { useRef, useState, useEffect, useCallback } from "react";

/**
 * useWebSocket – lightweight hook with auto‑reconnect.
 *
 * URL resolution priority:
 *   1. explicit `overrideUrl` param
 *   2. `VITE_WS_URL` env‑var (set via .env.local or vite.config)
 *   3. fallback to `ws://127.0.0.1:8000/ws`
 */

const FALLBACK_URL = "ws://127.0.0.1:8000/ws";

type Ready = typeof WebSocket.prototype.readyState;

export function useWebSocket(overrideUrl?: string) {
  const wsUrl = overrideUrl || (import.meta.env.VITE_WS_URL as string) || FALLBACK_URL;

  const wsRef = useRef<WebSocket | null>(null);
  const [readyState, setReadyState] = useState<Ready>(WebSocket.CLOSED);
  const [lastMessage, setLastMessage] = useState<any>(null);
  const retryRef = useRef<number>(0);

  const connect = useCallback(() => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      retryRef.current = 0;
      setReadyState(ws.readyState);
      console.info("[WS] connected →", wsUrl);
    };

    ws.onmessage = (ev) => {
      try {
        setLastMessage(JSON.parse(ev.data));
      } catch {
        setLastMessage(ev.data);
      }
    };

    ws.onclose = () => {
      setReadyState(WebSocket.CLOSED);
      const delay = Math.min(4000, 500 * 2 ** retryRef.current);
      retryRef.current += 1;
      console.warn(`[WS] closed – retry in ${delay} ms`);
      setTimeout(connect, delay);
    };

    ws.onerror = () => {
      console.error("[WS] error – force close");
      ws.close();
    };
  }, [wsUrl]);

  const send = useCallback((msg: any) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }, []);

  useEffect(() => {
    connect();
    return () => wsRef.current?.close();
  }, [connect]);

  return { readyState, lastMessage, send, connect } as const;
}
