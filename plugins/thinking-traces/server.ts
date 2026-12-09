import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const MODE_CHANNEL = "thinking-traces-mode";

const modeSchema = z.object({ open: z.boolean() });

export const rpcContract = defineRpcContract({
  getMode: { input: z.null(), output: modeSchema },
  setMode: { input: modeSchema, output: modeSchema },
});

export default async function plugin(bb: BbPluginApi): Promise<void> {
  const settings = bb.settings.define({
    openByDefault: {
      type: "boolean",
      label: "Show thinking traces open",
      description:
        "Open every thinking trace in the timeline, including traces that finished streaming. Ctrl+T alternates between open and folded.",
      default: true,
    },
  });

  bb.rpc.register(rpcContract, {
    getMode: async () => ({ open: (await settings.get()).openByDefault }),
    setMode: async ({ open }) => {
      const next = await settings.experimental_set({ openByDefault: open });
      return { open: next.openByDefault };
    },
  });

  settings.onChange((next) => {
    bb.realtime.publish(MODE_CHANNEL, { open: next.openByDefault });
  });

  bb.log.info("loaded");
}
