import { beforeEach, describe, expect, it } from "vitest";
import {
  type InboxStore,
  ITEM_CREATED_REASON_CHARS,
  StoreError,
} from "../src/store/types.js";

export interface StoreHarness {
  store: InboxStore;
  advanceClock(): void;
}

export function storeContract(
  name: string,
  createHarness: () => StoreHarness,
): void {
  describe(name, () => {
    let harness: StoreHarness;
    let store: InboxStore;

    beforeEach(() => {
      harness = createHarness();
      store = harness.store;
    });

    const ask = async (threadId = "thr-1", text = "Which database?") =>
      store.createItem({ threadId, kind: "ask", text });

    describe("given a fresh store", () => {
      it("then it holds nothing", async () => {
        expect(await store.listItems()).toEqual([]);
        expect(await store.listEvents()).toEqual([]);
      });
    });

    describe("given an item created from a thread's reply", () => {
      it("then it is open and unverified, with no closure", async () => {
        const item = await store.createItem({
          threadId: "thr-1",
          kind: "ask",
          text: "Which database should this use?",
          detail: "The migration path differs between the two.",
          answers: [
            {
              label: "Postgres",
              text: "Use the shared Postgres.",
              route: "thread",
            },
            { label: "SQLite", text: "Keep it local.", route: "child" },
          ],
          blocking: true,
        });

        expect(item).toMatchObject({
          threadId: "thr-1",
          kind: "ask",
          text: "Which database should this use?",
          blocking: true,
          status: "open",
          verification: "unverified",
        });
        expect(item.id).not.toBe("");
        expect(item.closure).toBeUndefined();
        expect(item.closedAt).toBeUndefined();
        expect(await store.getItem(item.id)).toEqual(item);
      });

      it("then defaults are applied: no answers, not blocking", async () => {
        const item = await ask();
        expect(item.answers).toEqual([]);
        expect(item.blocking).toBe(false);
      });

      it("then the changelog records the creation with its identity and text", async () => {
        const item = await ask();

        const [event] = await store.listEvents();
        expect(event).toMatchObject({
          kind: "item-created",
          threadId: "thr-1",
          itemId: item.id,
          reason: "ask: Which database?",
        });
      });

      it("then a long text is clamped, so one item cannot flood the feed", async () => {
        const item = await store.createItem({
          threadId: "thr-1",
          kind: "status",
          text: `The migration ran on staging and ${"waited for the queue ".repeat(40)}`,
        });

        const [event] = await store.listEvents();
        expect(event?.itemId).toBe(item.id);
        expect(event?.reason.startsWith("status: ")).toBe(true);
        expect(event?.reason.endsWith("…")).toBe(true);
        expect(event?.reason.length).toBeLessThanOrEqual(
          ITEM_CREATED_REASON_CHARS,
        );
      });

      it("then a created item's life reads as created, closed and reopened", async () => {
        const item = await ask();
        harness.advanceClock();
        await store.closeItem(item.id, {
          how: "answered",
          evidence: "answered in the thread",
        });
        harness.advanceClock();
        await store.reopenItem(item.id, "the reply reopened it");

        const kinds = (await store.listEvents()).map((event) => event.kind);
        expect(kinds).toEqual(["item-reopened", "item-closed", "item-created"]);
        expect(
          (await store.listEvents()).every(
            (event) => event.itemId === item.id,
          ),
        ).toBe(true);
      });

      it("then the answers keep their order, so the recommended one stays first", async () => {
        const item = await store.createItem({
          threadId: "thr-1",
          kind: "ask",
          text: "Which database?",
          answers: [
            { label: "Recommended", text: "Postgres.", route: "thread" },
            { label: "Alternative", text: "SQLite.", route: "child" },
          ],
        });
        expect(item.answers.map((answer) => answer.label)).toEqual([
          "Recommended",
          "Alternative",
        ]);
        expect((await store.getItem(item.id))?.answers).toEqual(item.answers);
      });

      it("then an unknown id reads as no item, not an error", async () => {
        await ask();
        expect(await store.getItem("no-such-item")).toBeUndefined();
      });

      it("then a picker's identity survives the round trip, created and patched", async () => {
        const picker = { interactionId: "pint_1", questionId: "q0" };
        const created = await store.createItem({
          threadId: "thr-1",
          kind: "ask",
          text: "Database",
          blocking: true,
          picker,
        });

        expect(created.picker).toEqual(picker);
        expect((await store.getItem(created.id))?.picker).toEqual(picker);

        const patched = await store.updateItem(created.id, {
          picker: { ...picker, questionId: "q1" },
        });
        expect(patched.picker?.questionId).toBe("q1");
        expect((await store.getItem(created.id))?.picker?.questionId).toBe(
          "q1",
        );
      });

      it("then a pull request reference survives the round trip, created and patched", async () => {
        const pullRequest = {
          forge: "forgejo" as const,
          host: "mira.example.test",
          repo: "faekiva/monorepo",
          number: 12,
          url: "https://mira.example.test/faekiva/monorepo/pulls/12",
          title: "Add the PRs tab",
          branch: "bb/entei",
          baseBranch: "main",
        };
        const created = await store.createItem({
          threadId: "thr-1",
          kind: "pr",
          text: "PR #12 on Forgejo: Add the PRs tab",
          detail: "Blocked: 1 check is failing (lint).",
          pullRequest,
        });

        expect((await store.getItem(created.id))?.pullRequest).toEqual(
          pullRequest,
        );

        const patched = await store.updateItem(created.id, {
          pullRequest: { ...pullRequest, number: 13 },
        });
        expect(patched.pullRequest?.number).toBe(13);
        expect((await store.getItem(created.id))?.pullRequest?.number).toBe(13);
      });
    });

    describe("given items on several threads and of several kinds", () => {
      beforeEach(async () => {
        await store.createItem({
          threadId: "thr-1",
          kind: "ask",
          text: "Which database?",
        });
        harness.advanceClock();
        await store.createItem({
          threadId: "thr-2",
          kind: "offer",
          text: "I can update the docs.",
        });
        harness.advanceClock();
        await store.createItem({
          threadId: "thr-2",
          kind: "find",
          text: "The deploy script drops the lock.",
        });
      });

      it("then listing keeps creation order", async () => {
        const texts = (await store.listItems()).map((item) => item.text);
        expect(texts).toEqual([
          "Which database?",
          "I can update the docs.",
          "The deploy script drops the lock.",
        ]);
      });

      it("then listing narrows by thread, by threads, and by kind", async () => {
        expect(await store.listItems({ threadId: "thr-1" })).toHaveLength(1);
        expect(await store.listItems({ threadIds: ["thr-2"] })).toHaveLength(2);
        expect(await store.listItems({ kinds: ["offer"] })).toHaveLength(1);
        expect(
          await store.listItems({
            threadIds: ["thr-1", "thr-2"],
            kinds: ["ask", "find"],
          }),
        ).toHaveLength(2);
      });

      it("then an empty thread or kind filter matches nothing", async () => {
        expect(await store.listItems({ threadIds: [] })).toEqual([]);
        expect(await store.listItems({ kinds: [] })).toEqual([]);
      });

      it("then closed items leave the default list and come back on request", async () => {
        const [first] = await store.listItems({ threadId: "thr-1" });
        await store.closeItem(first!.id, { how: "answered" });

        expect(await store.listItems()).toHaveLength(2);
        expect(await store.listItems({ status: "closed" })).toHaveLength(1);
        expect(await store.listItems({ status: "all" })).toHaveLength(3);
      });
    });

    describe("given an open item", () => {
      it("then a patch changes the fields it names and leaves the rest alone", async () => {
        const item = await ask();
        harness.advanceClock();

        const updated = await store.updateItem(item.id, {
          text: "Which database, Postgres or SQLite?",
          verification: "verified",
          lastSeenAt: new Date().toISOString(),
        });

        expect(updated.text).toBe("Which database, Postgres or SQLite?");
        expect(updated.verification).toBe("verified");
        expect(updated.kind).toBe(item.kind);
        expect(updated.threadId).toBe(item.threadId);
        expect(updated.createdAt).toBe(item.createdAt);
        expect(Date.parse(updated.updatedAt)).toBeGreaterThan(
          Date.parse(item.updatedAt),
        );
        expect(await store.getItem(item.id)).toEqual(updated);
      });

      it("then a verified check keeps the evidence that settled it across reads", async () => {
        const item = await store.createItem({
          threadId: "thr-1",
          kind: "find",
          text: "The staging health URL returns 503.",
          premise: "the staging health URL is broken",
        });
        harness.advanceClock();

        const checked = await store.updateItem(item.id, {
          verification: "verified",
          verificationEvidence:
            "Loaded https://example.test/health: 503 as reported.",
        });

        expect(checked.verificationEvidence).toBe(
          "Loaded https://example.test/health: 503 as reported.",
        );
        expect(await store.getItem(item.id)).toEqual(checked);
      });

      it("then a patch that does not name the evidence leaves the check alone", async () => {
        const item = await store.createItem({
          threadId: "thr-1",
          kind: "find",
          text: "The staging health URL returns 503.",
          premise: "the staging health URL is broken",
        });
        const evidence = "Loaded https://example.test/health: 503.";
        await store.updateItem(item.id, {
          verification: "verified",
          verificationEvidence: evidence,
        });
        harness.advanceClock();

        const renamed = await store.updateItem(item.id, {
          text: "The staging health URL still returns 503.",
        });

        expect(renamed.verification).toBe("verified");
        expect(renamed.verificationEvidence).toBe(evidence);
        expect((await store.getItem(item.id))?.verificationEvidence).toBe(
          evidence,
        );
      });

      it("then a rewritten premise can drop the evidence the old claim earned", async () => {
        const item = await store.createItem({
          threadId: "thr-1",
          kind: "find",
          text: "The staging health URL returns 503.",
          premise: "the staging health URL is broken",
        });
        await store.updateItem(item.id, {
          verification: "verified",
          verificationEvidence: "Loaded https://example.test/health: 503.",
        });
        harness.advanceClock();

        const rewritten = await store.updateItem(item.id, {
          premise: "the new health URL is broken",
          verification: "unverified",
          verificationEvidence: null,
        });

        expect(rewritten.verification).toBe("unverified");
        expect(rewritten.verificationEvidence).toBeUndefined();
        expect((await store.getItem(item.id))?.verificationEvidence).toBeUndefined();
      });

      it("then a push held for a premise check is kept across reads", async () => {
        const item = await store.createItem({
          threadId: "thr-1",
          kind: "ask",
          text: "I can't continue until the staging health URL is back.",
          blocking: true,
          premise: "the staging health URL is broken",
        });
        expect(item.notifyPending).toBe(false);

        const held = await store.updateItem(item.id, { notifyPending: true });
        expect(held.notifyPending).toBe(true);
        expect((await store.getItem(item.id))?.notifyPending).toBe(true);

        const sent = await store.updateItem(item.id, { notifyPending: false });
        expect(sent.notifyPending).toBe(false);
        expect((await store.getItem(item.id))?.notifyPending).toBe(false);
      });

      it("then closing says how it ended and why, and the changelog records it", async () => {
        const item = await ask();
        harness.advanceClock();

        const closed = await store.closeItem(item.id, {
          how: "answered",
          evidence: "answered in the thread with Postgres",
        });

        expect(closed.status).toBe("closed");
        expect(closed.closure).toEqual({
          how: "answered",
          evidence: "answered in the thread with Postgres",
          at: closed.closedAt,
        });
        expect(await store.listItems()).toEqual([]);

        const [event] = await store.listEvents();
        expect(event).toMatchObject({
          kind: "item-closed",
          threadId: "thr-1",
          itemId: item.id,
          reason: "answered in the thread with Postgres",
        });
      });

      it("then closing twice keeps the first closure and records one closure", async () => {
        const item = await ask();
        await store.closeItem(item.id, { how: "answered", evidence: "first" });
        harness.advanceClock();
        const again = await store.closeItem(item.id, {
          how: "moot",
          evidence: "second",
        });

        expect(again.closure?.how).toBe("answered");
        expect(again.closure?.evidence).toBe("first");
        expect(
          (await store.listEvents()).filter(
            (event) => event.kind === "item-closed",
          ),
        ).toHaveLength(1);
      });

      it("then it can be reopened and the reopen is recorded", async () => {
        const item = await ask();
        await store.closeItem(item.id, { how: "archived" });
        harness.advanceClock();

        const reopened = await store.reopenItem(item.id, "thread unarchived");

        expect(reopened.status).toBe("open");
        expect(reopened.closure).toBeUndefined();
        expect(reopened.closedAt).toBeUndefined();
        expect(await store.listItems()).toHaveLength(1);

        const [event] = await store.listEvents();
        expect(event).toMatchObject({
          kind: "item-reopened",
          itemId: item.id,
          reason: "thread unarchived",
        });
      });

      it("then it hands back copies, so editing one cannot corrupt the store", async () => {
        const item = await store.createItem({
          threadId: "thr-1",
          kind: "ask",
          text: "Which database?",
          answers: [
            { label: "Postgres", text: "Use Postgres.", route: "thread" },
          ],
        });
        item.answers.push({
          label: "SQLite",
          text: "Use SQLite.",
          route: "child",
        });
        item.text = "tampered";

        const reread = await store.getItem(item.id);
        expect(reread?.text).toBe("Which database?");
        expect(reread?.answers).toHaveLength(1);
      });
    });

    describe("given an id the store does not hold", () => {
      it("then update, close and reopen all say not found", async () => {
        await expect(
          store.updateItem("no-such-item", { text: "x" }),
        ).rejects.toBeInstanceOf(StoreError);
        await expect(
          store.closeItem("no-such-item", { how: "moot" }),
        ).rejects.toMatchObject({ code: "not-found" });
        await expect(store.reopenItem("no-such-item")).rejects.toMatchObject({
          code: "not-found",
        });
      });
    });

    describe("given input that is not a valid item", () => {
      it("then a kind outside the six is refused at the boundary", async () => {
        await expect(
          store.createItem({
            threadId: "thr-1",
            // @ts-expect-error the boundary is what refuses an unknown kind
            kind: "todo",
            text: "Not one of the six",
          }),
        ).rejects.toThrow();
      });

      it("then an item with no thread is refused", async () => {
        await expect(
          store.createItem({ threadId: "", kind: "ask", text: "x" }),
        ).rejects.toThrow();
      });
    });

    describe("given events appended across threads", () => {
      it("then the feed is newest first and the sequence only grows", async () => {
        const first = await store.appendEvent({
          kind: "answer-sent",
          threadId: "thr-1",
          reason: "pressed Use Postgres",
        });
        harness.advanceClock();
        const second = await store.appendEvent({
          kind: "child-started",
          threadId: "thr-1",
          reason: "forked a child to update the docs",
        });
        harness.advanceClock();
        const third = await store.appendEvent({
          kind: "thread-archived",
          threadId: "thr-2",
          reason: "nothing left in it",
        });

        expect(second.seq).toBeGreaterThan(first.seq);
        expect(third.seq).toBeGreaterThan(second.seq);

        const feed = await store.listEvents();
        expect(feed.map((event) => event.seq)).toEqual([
          third.seq,
          second.seq,
          first.seq,
        ]);
        for (const event of feed) {
          expect(Number.isNaN(Date.parse(event.at))).toBe(false);
        }
      });

      it("then the feed narrows by thread, by kind, and by limit", async () => {
        await store.appendEvent({
          kind: "answer-sent",
          threadId: "thr-1",
          reason: "sent",
        });
        harness.advanceClock();
        await store.appendEvent({
          kind: "thread-shelved",
          threadId: "thr-2",
          reason: "shelved for a week",
        });
        harness.advanceClock();
        await store.appendEvent({
          kind: "pr-merged",
          threadId: "thr-2",
          reason: "PR 42 merged",
        });

        expect(await store.listEvents({ threadId: "thr-2" })).toHaveLength(2);
        expect(await store.listEvents({ kinds: ["answer-sent"] })).toHaveLength(
          1,
        );
        expect(await store.listEvents({ kinds: [] })).toEqual([]);
        expect((await store.listEvents({ limit: 1 }))[0]?.kind).toBe(
          "pr-merged",
        );
      });

      it("then an event that names no item is still recorded", async () => {
        const event = await store.appendEvent({
          kind: "thread-unarchived",
          threadId: "thr-1",
          reason: "the user unarchived it",
        });
        expect(event.itemId).toBeUndefined();
        expect(event.reason).toBe("the user unarchived it");
      });
    });
  });
}
