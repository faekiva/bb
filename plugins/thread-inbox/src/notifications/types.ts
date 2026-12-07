import type { NewBlocker } from "../extraction/blocking.js";

export const PUSH_CHANNELS = ["web", "desktop", "mobile"] as const;
export type PushChannel = (typeof PUSH_CHANNELS)[number];

export interface PushDelivery {
  ok: true;
  channels: PushChannel[];
}

export interface BlockerNotification extends NewBlocker {
  threadTitle: string | null;
}

export interface PushNotifier {
  notify(notification: BlockerNotification): Promise<PushDelivery>;
}

export interface NotificationLog {
  warn(message: string): void;
}
