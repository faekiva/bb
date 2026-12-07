import type { BlockerNotification } from "./types.js";

export const NOTIFICATION_TITLE_MAX_LENGTH = 80;
export const NOTIFICATION_BODY_MAX_LENGTH = 180;

export function notificationTitle(notification: BlockerNotification): string {
  const threadTitle = collapse(notification.threadTitle ?? "");
  if (threadTitle === "") {
    return notification.kind === "ask"
      ? "Blocked on your answer"
      : "Your task is waiting";
  }
  const label = notification.kind === "ask" ? "Blocked" : "Your task";
  return truncate(`${label}: ${threadTitle}`, NOTIFICATION_TITLE_MAX_LENGTH);
}

export function notificationBody(notification: BlockerNotification): string {
  return truncate(collapse(notification.text), NOTIFICATION_BODY_MAX_LENGTH);
}

export function truncate(text: string, max: number): string {
  const characters = [...text];
  if (characters.length <= max) return text;
  return `${characters.slice(0, max - 1).join("").trimEnd()}…`;
}

function collapse(text: string): string {
  return text.trim().replace(/\s+/gu, " ");
}
