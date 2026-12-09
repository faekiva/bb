import type { BbPluginApi, PluginThreadEventPayloads } from "@get-bb/plugin-sdk";

export type PluginThread = PluginThreadEventPayloads["thread.idle"]["thread"];

export type ThreadContextUsage = NonNullable<
  Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["context"]>>["usage"]
>;
