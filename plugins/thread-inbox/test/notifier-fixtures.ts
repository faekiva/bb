import type {
  BlockerNotification,
  PushDelivery,
  PushNotifier,
} from "../src/notifications/types.js";

export interface FakeNotifier extends PushNotifier {
  readonly notifications: BlockerNotification[];
}

export interface FakeNotifierOptions {
  failWhen?: (notification: BlockerNotification) => boolean;
}

export function createFakeNotifier(
  options: FakeNotifierOptions = {},
): FakeNotifier {
  const notifications: BlockerNotification[] = [];

  return {
    notifications,
    async notify(notification: BlockerNotification): Promise<PushDelivery> {
      notifications.push(notification);
      if (options.failWhen?.(notification) === true) {
        throw new Error(
          `push-notifications refused the push for ${notification.itemId}`,
        );
      }
      return { ok: true, channels: ["mobile"] };
    },
  };
}
