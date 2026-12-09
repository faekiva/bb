export const MODE_CACHE_KEY = "thinking-traces:mode";

const listeners = new Set<(open: boolean) => void>();

let writer: ((open: boolean) => void) | null = null;

function readCachedMode(): boolean {
  try {
    return globalThis.localStorage?.getItem(MODE_CACHE_KEY) !== "folded";
  } catch {
    return true;
  }
}

function writeCachedMode(open: boolean): void {
  try {
    globalThis.localStorage?.setItem(MODE_CACHE_KEY, open ? "open" : "folded");
  } catch {
    return;
  }
}

let openMode = readCachedMode();

export function getOpenMode(): boolean {
  return openMode;
}

export function setOpenMode(open: boolean): void {
  if (open === openMode) return;
  openMode = open;
  writeCachedMode(open);
  for (const listener of listeners) listener(open);
}

export function subscribeOpenMode(
  listener: (open: boolean) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setModeWriter(next: ((open: boolean) => void) | null): void {
  writer = next;
}

export function setOpenModeAndSave(open: boolean): void {
  const changed = open !== openMode;
  setOpenMode(open);
  if (changed) writer?.(open);
}

export function toggleOpenMode(): void {
  setOpenModeAndSave(!openMode);
}
