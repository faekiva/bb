import type { Item } from "../store/types.js";

export function isClaimItem(item: Item): boolean {
  if (item.status !== "open") return false;
  return (item.premise ?? "").trim() !== "";
}

export function claimKey(item: Item): string {
  return `${item.id}\u0000${(item.premise ?? "").trim()}`;
}
