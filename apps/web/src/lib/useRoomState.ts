// WebSocket hook for synced room state (names/lore/turn/layout). The server is authoritative;
// this hook reflects its broadcasts and exposes a typed `send`. Auto-reconnects on drop.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type ClientMessage,
  type RoomState,
  type ServerMessage,
  ServerMessageSchema,
} from '@inklink/shared';
import { WS_URL } from './env.js';

export interface RoomConnection {
  roomId: string;
  identity: string;
  name: string;
}

export function useRoomState(conn: RoomConnection | null): {
  roomState: RoomState | null;
  connected: boolean;
  send: (msg: ClientMessage) => void;
} {
  const [roomState, setRoomState] = useState<RoomState | null>(null);
  const [connected, setConnected] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);

  const send = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }, []);

  useEffect(() => {
    if (!conn) return;
    let closedByUs = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;

    const open = () => {
      const qs = new URLSearchParams({
        roomId: conn.roomId,
        identity: conn.identity,
        name: conn.name,
      });
      const ws = new WebSocket(`${WS_URL}/ws?${qs.toString()}`);
      wsRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        setConnected(true);
      };
      ws.onmessage = (ev) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(ev.data);
        } catch {
          return;
        }
        const result = ServerMessageSchema.safeParse(parsed);
        if (!result.success) return;
        const msg: ServerMessage = result.data;
        if (msg.type === 'state') setRoomState(msg.state);
      };
      ws.onclose = () => {
        setConnected(false);
        if (closedByUs) return;
        attempt += 1;
        const delay = Math.min(500 * 2 ** (attempt - 1), 5000);
        reconnectTimer = setTimeout(open, delay);
      };
      ws.onerror = () => ws.close();
    };

    open();

    return () => {
      closedByUs = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [conn?.roomId, conn?.identity, conn?.name]);

  return { roomState, connected, send };
}
