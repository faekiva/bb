import type { Item } from "../store/types.js";
import { type FiledFind, FORGE_LABELS } from "./types.js";

export const MAX_TITLE_CHARS = 200;

export function clampTitle(text: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  if (flat.length <= MAX_TITLE_CHARS) return flat;
  const cut = flat.slice(0, MAX_TITLE_CHARS);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 60 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

export function findTitle(find: Pick<Item, "text">): string {
  return clampTitle(find.text);
}

export interface IssueThread {
  readonly id: string;
  readonly title: string;
}

export function issueBody(
  find: Pick<Item, "text" | "detail" | "premise">,
  thread: IssueThread,
): string {
  const lines = [find.text.trim()];
  if (find.detail !== undefined && find.detail.trim() !== "") {
    lines.push("", find.detail.trim());
  }
  if (find.premise !== undefined && find.premise.trim() !== "") {
    lines.push("", `Reported premise: ${find.premise.trim()}`);
  }
  lines.push(
    "",
    `Noticed in bb thread "${thread.title}" (${thread.id}).`,
    "Filed by the Thread Inbox plugin because the workflow-substrate store was unreachable.",
  );
  return lines.join("\n");
}

export function filedMessage(filed: FiledFind): string {
  const { destination, reference } = filed;
  if (destination.kind === "forge") {
    const label = FORGE_LABELS[destination.forge];
    return reference.kind === "issue"
      ? `Filed as a ${label} issue: ${reference.url}`
      : `Filed as a ${label} issue`;
  }
  if (reference.kind !== "task") {
    return `Filed in ${destination.label}`;
  }
  return destination.kind === "plan"
    ? `Filed in ${destination.label} as task ${reference.taskId}`
    : `Filed as task ${reference.taskId}, in ${destination.label}`;
}
