import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import plugin, { MODE_CHANNEL } from "./server.js";

async function load(): Promise<
  Awaited<ReturnType<typeof createFakePluginHost>>
> {
  const host = createFakePluginHost({ pluginId: "thinking-traces" });
  await plugin(host.bb);
  return host;
}

describe("thinking traces server", () => {
  it("starts with thinking traces open", async () => {
    const host = await load();

    await expect(host.harness.callRpc("getMode", null)).resolves.toEqual({
      open: true,
    });
  });

  it("persists a fold and tells every window", async () => {
    const host = await load();

    await expect(
      host.harness.callRpc("setMode", { open: false }),
    ).resolves.toEqual({ open: false });
    await expect(host.harness.callRpc("getMode", null)).resolves.toEqual({
      open: false,
    });
    expect(host.harness.realtimeSignals.at(-1)).toEqual({
      channel: MODE_CHANNEL,
      payload: { open: false },
    });
  });

  it("follows a change made on the plugin settings page", async () => {
    const host = await load();

    await host.harness.setSettings({ openByDefault: false });

    await expect(host.harness.callRpc("getMode", null)).resolves.toEqual({
      open: false,
    });
    expect(host.harness.realtimeSignals.at(-1)).toEqual({
      channel: MODE_CHANNEL,
      payload: { open: false },
    });
  });
});
