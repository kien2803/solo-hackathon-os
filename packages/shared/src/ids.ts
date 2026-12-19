// Compact unique ids: prefix + time-ordered base36 + random suffix.
// Isomorphic — runs in Node and the browser (web imports @shos/shared).

export function newId(prefix: string): string {
  const uuid = (globalThis as { crypto?: { randomUUID?: () => string } })
    .crypto?.randomUUID?.().replace(/-/g, '');
  const rand = uuid?.slice(0, 12) ?? Math.random().toString(36).slice(2, 14);
  return `${prefix}_${Date.now().toString(36)}${rand}`;
}

export function now(): string {
  return new Date().toISOString();
}
