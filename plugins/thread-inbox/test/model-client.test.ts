import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import { createThreadModelClient } from "../src/model/client.js";

const hosts: ReturnType<typeof createFakePluginHost>[] = [];

function fakeHost(
  overrides: Record<string, (...args: never[]) => unknown> = {},
): ReturnType<typeof createFakePluginHost> {
  const host = createFakePluginHost({
    pluginId: "thread-inbox",
    sdk: {
      threads: {
        spawn: async () => ({ id: "thr-worker" }),
        wait: async () => ({
          matched: true,
          target: { kind: "status" },
          thread: makeThreadResponse({ id: "thr-worker", status: "idle" }),
          threadId: "thr-worker",
        }),
        output: async () => ({ output: '{"items":[],"closed":[]}' }),
        archive: async () => ({}),
        stop: async () => ({}),
        ...overrides,
      },
    },
  });
  hosts.push(host);
  return host;
}

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

describe("given the extraction model client on a bb host", () => {
  it("then it runs one hidden worker on the requested model and releases it", async () => {
    const host = fakeHost();
    const model = createThreadModelClient(host.bb);

    const output = await model.complete({
      model: "neuralwatt/nw-flash",
      prompt: "Which database?",
      projectId: "proj-1",
    });

    expect(output).toBe('{"items":[],"closed":[]}');
    expect(host.harness.inspection.sdk.callsTo("threads.spawn")).toEqual([
      [
        {
          projectId: "proj-1",
          prompt: "Which database?",
          model: "neuralwatt/nw-flash",
          title: "thread-inbox extraction",
          visibility: "hidden",
          environment: { type: "project-default" },
          pluginMetadata: { purpose: "thread-inbox-extraction" },
          origin: "plugin",
          originPluginId: "thread-inbox",
        },
      ],
    ]);
    expect(host.harness.inspection.sdk.callsTo("threads.wait")).toEqual([
      [{ threadId: "thr-worker", status: "idle", timeoutMs: 120_000 }],
    ]);
    expect(host.harness.inspection.sdk.callsTo("threads.archive")).toEqual([
      [{ threadId: "thr-worker" }],
    ]);
    expect(host.harness.inspection.sdk.callsTo("threads.stop")).toEqual([
      [{ threadId: "thr-worker" }],
    ]);
  });

  it("then a worker that never goes idle is still archived and stopped", async () => {
    const host = fakeHost({
      wait: async () => {
        throw new Error("timed out waiting for idle");
      },
    });
    const model = createThreadModelClient(host.bb);

    await expect(
      model.complete({
        model: "neuralwatt/nw-flash-flex",
        prompt: "Which database?",
        projectId: "proj-1",
      }),
    ).rejects.toThrow("timed out waiting for idle");

    expect(host.harness.inspection.sdk.callsTo("threads.archive")).toEqual([
      [{ threadId: "thr-worker" }],
    ]);
    expect(host.harness.inspection.sdk.callsTo("threads.stop")).toEqual([
      [{ threadId: "thr-worker" }],
    ]);
  });
});
