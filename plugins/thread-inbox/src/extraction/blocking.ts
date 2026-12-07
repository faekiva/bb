import type { ItemKind } from "../store/types.js";

export const BLOCKING_ITEM_KINDS = ["ask", "your-task"] as const;
export type BlockingItemKind = (typeof BLOCKING_ITEM_KINDS)[number];

const BLOCKING_KIND_SET: ReadonlySet<ItemKind> = new Set(BLOCKING_ITEM_KINDS);

export function isBlockingItemKind(kind: ItemKind): kind is BlockingItemKind {
  return BLOCKING_KIND_SET.has(kind);
}

export interface NewBlocker {
  itemId: string;
  threadId: string;
  kind: BlockingItemKind;
  text: string;
  premise?: string;
}
