import { SERVER_URL } from './env.js';

export interface TokenResponse {
  roomId: string;
  identity: string;
  token: string;
  url: string;
}

export interface RoomInfo {
  roomId: string;
  exists: boolean;
  playerCount: number;
}

export async function createRoom(): Promise<string> {
  const res = await fetch(`${SERVER_URL}/api/rooms`, { method: 'POST' });
  if (!res.ok) throw new Error(`Failed to create room (${res.status})`);
  return (await res.json()).roomId as string;
}

export async function getRoomInfo(roomId: string): Promise<RoomInfo> {
  const res = await fetch(`${SERVER_URL}/api/rooms/${encodeURIComponent(roomId)}`);
  if (!res.ok) throw new Error(`Failed to look up room (${res.status})`);
  return res.json();
}

export async function getToken(
  roomId: string,
  identity: string,
  name: string,
  ticket: string,
): Promise<TokenResponse> {
  const res = await fetch(`${SERVER_URL}/api/rooms/${encodeURIComponent(roomId)}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identity, name, ticket }),
  });
  if (!res.ok) throw new Error(`Failed to get token (${res.status})`);
  return res.json();
}
