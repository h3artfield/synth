import { useRef, useState, useEffect, useCallback } from "react";

/**
 * useWebSocket – lightweight hook with auto-reconnect.
 *
 * URL resolution priority:
 *   1. explicit `overrideUrl` param
 *   2. VITE_WS_URL env-var
 *   3. fallback to ws://127.0.0.1:8000/ws
 */
const FALLBACK_URL = "ws://127.0.0.1:8000/ws";

type Ready = typeof WebSocket.prototype.readyState;

export function useWebSocket(overrideUrl?: string) {
  const wsUrl =
    overrideUrl ||
    (import.meta.env.VITE_WS_URL as string | undefined) ||
    FALLBACK_URL;

  // ───────────────────────────────────────────────────────── refs / state
  const wsRef      = useRef<WebSocket | null>(null);
  const retryRef   = useRef(0);
  const [ready, setReady]         = useState<Ready>(WebSocket.CLOSED);
  const [lastMsg, setLastMsg]     = useState<unknown>(null);

  // ───────────────────────────────────────────────────────── helpers
  const openSocket = useCallback(() => {
    // Already connecting / open → nothing to do
    if (
      wsRef.current &&
      (wsRef.current.readyState === WebSocket.OPEN ||
        wsRef.current.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      retryRef.current = 0;
      setReady(ws.readyState);
      console.info("[WS] connected →", wsUrl);
    };

    ws.onmessage = (ev) => {
      try {
        setLastMsg(JSON.parse(ev.data));
      } catch {
        setLastMsg(ev.data);
      }
    };

    ws.onclose = () => {
      setReady(WebSocket.CLOSED);
      const delay = Math.min(4000, 500 * 2 ** retryRef.current++);
      console.warn(`[WS] closed – retry in ${delay} ms`);
      setTimeout(openSocket, delay);
    };

    ws.onerror = () => {
      // forces ‘onclose’ → reconnect path
      console.error("[WS] error – force close");
      ws.close();
    };
  }, [wsUrl]);

  const send = useCallback((msg: unknown) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
    }
  }, []);

  // ───────────────────────────────────────────────────────── mount / unmount
  useEffect(() => {
    openSocket();

    // In *production* build we want a clean shutdown,
    // in React-18 Strict-Mode dev build we *skip* closing so that the
    // “fake” unmount doesn’t kill the connection.
    return () => {
      if (import.meta.env.PROD) {
        wsRef.current?.close();
      }
    };
  }, [openSocket]);

  return {
    readyState: ready,
    lastMessage: lastMsg,
    send,
    /** manually trigger a reconnect */
    connect: openSocket,
  } as const;
}
