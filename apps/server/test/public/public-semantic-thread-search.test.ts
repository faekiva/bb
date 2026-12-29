import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { archiveThread } from "@bb/db";
import { threadSearchResponseSchema } from "@bb/server-contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  seedEvent,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";

const PLUGIN = "bb--semantic-search";

describe("searching threads by meaning", () => {
  let harness: RunningTestServer;
  let memory: Server;
  let asked: { filters: { session_file_names: string[] } }[];
  let results: unknown[];
  let projectId: string;

  const search = async (path = "query=phone%20alerts&mode=semantic") => {
    const response = await fetch(
      `${harness.baseUrl}/api/v1/threads/search?${path}`,
    );
    return {
      status: response.status,
      body: (await response.json()) as unknown,
    };
  };
  const hit = (session: string, similarity: number) => ({
    text: `User: about ${session}`,
    similarity,
    metadata: { session_file: `/any/${session}.jsonl` },
  });

  beforeEach(async () => {
    asked = [];
    results = [];
    memory = createServer((request, response) => {
      let body = "";
      request.on("data", (part) => (body += String(part)));
      request.on("end", () => {
        asked.push(JSON.parse(body));
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ results }));
      });
    });
    await new Promise<void>((resolve) =>
      memory.listen(0, "127.0.0.1", resolve),
    );
    harness = await startTestServer();
    const { host } = seedHostSession(harness.deps);
    projectId = seedProjectWithSource(harness.deps, { hostId: host.id }).project
      .id;
  });
  afterEach(async () => {
    await harness.cleanup();
    await new Promise((resolve) => memory.close(resolve));
  });

  function thread(title: string, session: string, hidden = false) {
    const { id } = seedThread(harness.deps, {
      projectId,
      title,
      ...(hidden ? { visibility: "hidden" as const } : {}),
    });
    seedEvent(harness.deps, {
      threadId: id,
      sequence: 1,
      type: "thread/identity",
      providerThreadId: session,
      scope: { kind: "thread" },
      data: { providerThreadId: session },
    });
    return id;
  }

  async function turnOn() {
    await harness.pluginService.install("builtin:semantic-search", {
      kind: "root",
    });
    const { port } = memory.address() as AddressInfo;
    await harness.pluginService.updateSettings(PLUGIN, {
      memoryUrl: `http://127.0.0.1:${port}`,
    });
  }

  it("groups what the plugin finds, closest first, and never offers hidden threads", async () => {
    await turnOn();
    const open = thread("Alerts not firing", "pi_open");
    const closer = thread("Push setup", "pi_closer");
    const archived = thread("Old alerts", "pi_archived");
    thread("Helper", "pi_hidden", true);
    archiveThread(harness.db, harness.hub, archived);
    results = [
      hit("pi_hidden", 0.8),
      hit("pi_closer", 0.76),
      hit("pi_archived", 0.75),
      hit("pi_open", 0.74),
    ];

    const { status, body } = await search();

    expect(status).toBe(200);
    const found = threadSearchResponseSchema.parse(body);
    expect(
      found.active.results.map((result) => [
        result.thread.id,
        result.similarity,
        result.excerpt,
      ]),
    ).toEqual([
      [closer, 0.76, "about pi_closer"],
      [open, 0.74, "about pi_open"],
    ]);
    expect(found.archived.results.map(({ thread: { id } }) => id)).toEqual([
      archived,
    ]);
    expect(asked[0]?.filters.session_file_names.sort()).toEqual([
      "pi_archived.jsonl",
      "pi_closer.jsonl",
      "pi_open.jsonl",
    ]);
  });

  it("says how to turn it on when the plugin is off", async () => {
    await turnOn();
    await harness.pluginService.setEnabled(PLUGIN, false);
    expect(await search()).toMatchObject({
      status: 501,
      body: { code: "not_configured" },
    });
  });

  it("reports a memory service that is down, and leaves text search alone", async () => {
    await turnOn();
    const words = thread("Phone alerts", "pi_words");
    await harness.pluginService.updateSettings(PLUGIN, {
      memoryUrl: "http://127.0.0.1:1",
    });

    expect(await search()).toMatchObject({
      status: 503,
      body: { code: "semantic_search_unavailable" },
    });
    expect(await search("query=phone%20alerts")).toMatchObject({
      status: 200,
      body: { active: { results: [{ thread: { id: words } }] } },
    });
    expect(await search("query=phone&mode=nope")).toMatchObject({
      status: 400,
    });
  });
});
