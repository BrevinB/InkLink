// Stable per-browser identity (the join key shared by the ws room state and LiveKit). Persisted
// so a refresh rejoins as the same participant rather than spawning a duplicate.
const ID_KEY = 'inklink.identity';
const NAME_KEY = 'inklink.name';

export function getIdentity(): string {
  let id = localStorage.getItem(ID_KEY);
  if (!id) {
    id = `p_${crypto.randomUUID().slice(0, 8)}`;
    localStorage.setItem(ID_KEY, id);
  }
  return id;
}

export function getStoredName(): string {
  return localStorage.getItem(NAME_KEY) ?? '';
}

export function setStoredName(name: string): void {
  localStorage.setItem(NAME_KEY, name);
}
