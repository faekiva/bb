import type { CompletionRequest, ModelClient } from "../src/model/client.js";
import { createMemoryStore } from "../src/store/memory.js";
import type { InboxStore } from "../src/store/types.js";

export const START = "2026-12-05T00:00:00.000Z";
const DAY_MS = 24 * 60 * 60 * 1000;

export interface TestStore {
  store: InboxStore;
  now(): Date;
  advanceDays(days: number): void;
}

export function createTestStore(): TestStore {
  let clock = START;
  let next = 0;
  const store = createMemoryStore({
    now: () => new Date(clock),
    newId: () => `item-${++next}`,
  });
  return {
    store,
    now: () => new Date(clock),
    advanceDays(days) {
      clock = new Date(Date.parse(clock) + days * DAY_MS).toISOString();
    },
  };
}

export interface FakeModel extends ModelClient {
  requests: CompletionRequest[];
}

export function createFakeModel(replies: string[]): FakeModel {
  const queued = [...replies];
  const requests: CompletionRequest[] = [];
  return {
    requests,
    async complete(request) {
      requests.push(request);
      const reply = queued.shift();
      if (reply === undefined) throw new Error("no model reply queued");
      return reply;
    },
  };
}

export function modelJson(payload: {
  items?: readonly unknown[];
  closed?: readonly unknown[];
}): string {
  return JSON.stringify({
    items: payload.items ?? [],
    closed: payload.closed ?? [],
  });
}

export const SIX_KINDS_REPLY = modelJson({
  items: [
    {
      kind: "ask",
      text: "Which database should the migration target?",
      blocking: true,
      answers: [
        { label: "Postgres", text: "Use the shared Postgres.", route: "thread" },
        { label: "SQLite", text: "Keep it local.", route: "child" },
      ],
    },
    {
      kind: "offer",
      text: "I can also tidy the deployment docs.",
      answers: [{ label: "Yes", text: "Yes, tidy them.", route: "child" }],
    },
    {
      kind: "your-task",
      text: "Create a read-only database token.",
      blocking: true,
    },
    {
      kind: "find",
      text: "The staging health URL returns 503.",
      premise: "the staging health URL is broken",
    },
    {
      kind: "status",
      text: "The migration is blocked on the database choice.",
    },
    {
      kind: "pr",
      text: "Opened forgejo.example/o/r#42 against main.",
    },
  ],
});
