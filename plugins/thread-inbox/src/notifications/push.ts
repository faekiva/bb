import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { notificationBody, notificationTitle } from "./text.js";
import type {
  BlockerNotification,
  PushDelivery,
  PushNotifier,
} from "./types.js";

export const PUSH_NOTIFICATIONS_PLUGIN_ID = "push-notifications";
export const SEND_NOTIFICATION_METHOD = "notifications.send";

export const pushDeliverySchema = z
  .object({
    ok: z.literal(true),
    channels: z.array(z.enum(["web", "desktop", "mobile"])),
  })
  .strict();

export type PushNotifierDeps = Pick<BbPluginApi, "sdk">;

export function createPushNotifier(bb: PushNotifierDeps): PushNotifier {
  return {
    async notify(notification: BlockerNotification): Promise<PushDelivery> {
      return await bb.sdk.plugins.callRpc<PushDelivery>({
        pluginId: PUSH_NOTIFICATIONS_PLUGIN_ID,
        method: SEND_NOTIFICATION_METHOD,
        input: {
          title: notificationTitle(notification),
          body: notificationBody(notification),
          threadId: notification.threadId,
        },
        outputSchema: pushDeliverySchema,
      });
    },
  };
}
