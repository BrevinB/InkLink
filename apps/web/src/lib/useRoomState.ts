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

// Under the idle timeouts of common proxies; the server answers without waking the room.
const PING_MS = 30_000;

export interface RoomConnection {
  roomId: string;
  identity: string;
  name: string;
}

export function useRoomState(conn: RoomConnection | null): {
  roomState: RoomState | null;
  connected: boolean;
  /** Capability issued only after this socket has passed server-side room admission. */
  admissionTicket: string | null;
  /** Set when the server rejected us for good (room full, bad params) — no reconnect is coming. */
  fatalError: string | null;
  send: (msg: ClientMessage) => void;
} {
  const [roomState, setRoomState] = useState<RoomState | null>(null);
  const [connected, setConnected] = useState(false);
  const [admissionTicket, setAdmissionTicket] = useState<string | null>(null);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const lastErrorRef = useRef<string | null>(null);

  const send = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }, []);

  useEffect(() => {
    if (!conn) return;
    let closedByUs = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    let attempt = 0;
    setFatalError(null);
    setAdmissionTicket(null);
    lastErrorRef.current = null;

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
        pingTimer = setInterval(() => ws.send('ping'), PING_MS);
        // A reconnect receives a fresh capability; never reuse one tied to the previous socket.
        setAdmissionTicket(null);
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
        if (msg.type === 'admitted') setAdmissionTicket(msg.ticket);
        else if (msg.type === 'state') setRoomState(msg.state);
        else if (msg.type === 'error') lastErrorRef.current = msg.message;
      };
      ws.onclose = (ev) => {
        clearInterval(pingTimer);
        setConnected(false);
        setAdmissionTicket(null);
        if (closedByUs) return;
        // 1008 = policy violation: the server rejected us on purpose (room full, bad params).
        // Reconnecting would loop forever against the same rejection — surface it instead.
        if (ev.code === 1008) {
          setFatalError(lastErrorRef.current ?? ev.reason ?? 'The server rejected this connection.');
          return;
        }
        attempt += 1;
        const delay = Math.min(500 * 2 ** (attempt - 1), 5000);
        reconnectTimer = setTimeout(open, delay);
      };
      ws.onerror = () => ws.close();
    };

    open();

    return () => {
      closedByUs = true;
      clearInterval(pingTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [conn?.roomId, conn?.identity, conn?.name]);

  return { roomState, connected, admissionTicket, fatalError, send };
}
