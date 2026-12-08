import type { Item } from "../store/types.js";

export const RECENTLY_CLOSED_WINDOW_MS = 24 * 60 * 60 * 1000;
export const RECENTLY_CLOSED_LIMIT = 20;

export interface RecentlyClosedOptions {
  now: Date;
  windowMs?: number;
  limit?: number;
}

export interface ClosedItemCandidate {
  id?: string | undefined;
  kind: Item["kind"];
  text: string;
}

export function recentlyClosed(
  items: readonly Item[],
  options: RecentlyClosedOptions,
): Item[] {
  const windowMs = options.windowMs ?? RECENTLY_CLOSED_WINDOW_MS;
  const limit = options.limit ?? RECENTLY_CLOSED_LIMIT;
  const since = options.now.getTime() - windowMs;
  return items
    .flatMap((item) => {
      if (item.status !== "closed" || item.closedAt === undefined) return [];
      if (item.picker !== undefined) return [];
      const closedAt = Date.parse(item.closedAt);
      return Number.isNaN(closedAt) || closedAt < since
        ? []
        : [{ item, closedAt }];
    })
    .sort((left, right) => right.closedAt - left.closedAt)
    .slice(0, limit)
    .map((entry) => entry.item);
}

export function normalizeItemText(text: string): string {
  return text.trim().replace(/\s+/gu, " ").toLowerCase();
}

export function restatedClosedItem(
  entry: ClosedItemCandidate,
  closed: readonly Item[],
): Item | undefined {
  if (entry.id !== undefined) {
    const byId = closed.find(
      (item) => item.id === entry.id && item.kind === entry.kind,
    );
    if (byId !== undefined) return byId;
  }
  const text = normalizeItemText(entry.text);
  return closed.find(
    (item) => item.kind === entry.kind && normalizeItemText(item.text) === text,
  );
}

export function reopenReason(text: string): string {
  const line = text.trim().replace(/\s+/gu, " ");
  return line.length <= 120
    ? `the reply reopened it: ${line}`
    : `the reply reopened it: ${line.slice(0, 119)}…`;
}
