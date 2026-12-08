import { describe, expect, it } from "vitest";
import type { VerifiedPushes } from "../src/notifications/verified.js";
import type { InboxStore, Item, NewItem } from "../src/store/types.js";
import {
  type VerifierRequest,
  type VerifierThreads,
  VerifierTimeoutError,
} from "../src/verification/threads.js";
import {
  type ClaimVerifier,
  createClaimVerifier,
} from "../src/verification/verify.js";
import { createTestStore, START } from "./fixtures.js";

interface Hooks {
  onCheck?: () => Promise<void>;
}

const WINDOW_MS = 600_000;
const STALE_AFTER_MS = WINDOW_MS * 2;

interface Bench {
  store: InboxStore;
  verifier: ClaimVerifier;
  requests: VerifierRequest[];
  warnings: string[];
  pushed: string[];
  hooks: Hooks;
  changes(): number;
  advanceMs(ms: number): void;
  claim(input?: Partial<NewItem>): Promise<Item>;
}

function verdict(name: string, evidence: string): string {
  return JSON.stringify({ verdict: name, evidence });
}

function createBench(
  replies: Array<string | Error>,
  options: {
    maxAttempts?: number;
    concurrency?: number;
    shelved?: () => Promise<ReadonlySet<string>>;
  } = {},
): Bench {
  const testStore = createTestStore();
  const requests: VerifierRequest[] = [];
  const warnings: string[] = [];
  const pushed: string[] = [];
  const hooks: Hooks = {};
  let changes = 0;
  let clock = Date.parse(START);
  const queued = [...replies];
  const pushes: VerifiedPushes = {
    async push(itemId) {
      pushed.push(itemId);
      return "pushed";
    },
    async flush() {
      return { pushed: 0, failed: 0 };
    },
  };

  const threads: VerifierThreads = {
    timeoutMs: WINDOW_MS,
    async check(request) {
      requests.push(request);
      await hooks.onCheck?.();
      const reply = queued.shift();
      if (reply === undefined) throw new Error("no verifier reply queued");
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };

  const verifier = createClaimVerifier({
    store: testStore.store,
    threads,
    log: {
      warn(message) {
        warnings.push(message);
      },
    },
    changed: () => {
      changes += 1;
    },
    pushes,
    ...(options.maxAttempts === undefined
      ? {}
      : { maxAttempts: options.maxAttempts }),
    ...(options.concurrency === undefined
      ? {}
      : { concurrency: options.concurrency }),
    ...(options.shelved === undefined ? {} : { shelved: options.shelved }),
    now: () => clock,
  });

  return {
    store: testStore.store,
    verifier,
    requests,
    warnings,
    pushed,
    hooks,
    changes: () => changes,
    advanceMs(ms) {
      clock += ms;
    },
    async claim(input = {}) {
      return testStore.store.createItem({
        threadId: "thr-1",
        kind: "find",
        text: "The staging health URL returns 503.",
        premise: "the staging health URL is broken",
        ...input,
      });
    },
  };
}

describe("given an item resting on a claim a verifier thread confirmed", () => {
  it("then it shows a spinning check while the verifier runs and a verified check with its evidence after", async () => {
    const bench = createBench([
      verdict("verified", "Loaded https://example.test/health: 503 as reported."),
    ]);
    const item = await bench.claim();

    let duringCheck: string | undefined;
    bench.hooks.onCheck = async () => {
      duringCheck = (await bench.store.getItem(item.id))?.verification;
    };

    const report = await bench.verifier.verifyPending();

    expect(report).toEqual({
      claims: 1,
      verified: 1,
      dismissed: 0,
      failed: 0,
      skipped: 0,
    });
    expect(duringCheck).toBe("verifying");
    expect(bench.changes()).toBeGreaterThanOrEqual(2);
    expect(bench.requests).toHaveLength(1);
    expect(bench.requests[0]).toMatchObject({
      threadId: "thr-1",
      itemId: item.id,
    });
    expect(bench.requests[0]?.prompt).toContain(
      "<claim>the staging health URL is broken</claim>",
    );

    const settled = await bench.store.getItem(item.id);
    expect(settled).toMatchObject({
      status: "open",
      verification: "verified",
      verificationEvidence:
        "Loaded https://example.test/health: 503 as reported.",
    });
    expect(settled?.closure).toBeUndefined();
    expect(
      (await bench.store.listEvents()).filter(
        (event) => event.kind !== "item-created",
      ),
    ).toEqual([]);
  });
});

describe("given a verified check whose claim the reply then rewrote", () => {
  it("then the next attempt spins with no old evidence and settles on its own", async () => {
    const bench = createBench([
      verdict("verified", "Loaded https://new.example.test/health: 503."),
    ]);
    const item = await bench.claim();
    await bench.store.updateItem(item.id, {
      verification: "verified",
      verificationEvidence: "Loaded https://old.example.test/health: 503.",
    });
    await bench.store.updateItem(item.id, {
      premise: "the new health URL is broken",
      verification: "unverified",
      verificationEvidence: null,
    });

    let duringCheck: Item | undefined;
    bench.hooks.onCheck = async () => {
      duringCheck = await bench.store.getItem(item.id);
    };

    await bench.verifier.verifyPending();

    expect(duringCheck).toMatchObject({ verification: "verifying" });
    expect(duringCheck?.verificationEvidence).toBeUndefined();
    const settled = await bench.store.getItem(item.id);
    expect(settled).toMatchObject({
      verification: "verified",
      verificationEvidence: "Loaded https://new.example.test/health: 503.",
    });
  });

  it("then evidence a caller forgot to clear cannot ride into the new attempt", async () => {
    const bench = createBench([
      verdict("verified", "Loaded https://new.example.test/health: 503."),
    ]);
    const item = await bench.claim();
    await bench.store.updateItem(item.id, {
      premise: "the new health URL is broken",
      verification: "unverified",
      verificationEvidence: "Loaded https://old.example.test/health: 503.",
    });

    let duringCheck: Item | undefined;
    bench.hooks.onCheck = async () => {
      duringCheck = await bench.store.getItem(item.id);
    };

    await bench.verifier.verifyPending();

    expect(duringCheck).toMatchObject({ verification: "verifying" });
    expect(duringCheck?.verificationEvidence).toBeUndefined();
  });
});

describe("given a claim that does not hold when the verifier uses it", () => {
  it("then the item is dismissed with the check and its evidence in the changelog", async () => {
    const bench = createBench([
      verdict("refuted", "The URL answered 200 OK from this host."),
    ]);
    const item = await bench.claim();

    const report = await bench.verifier.verifyPending();

    expect(report).toMatchObject({ claims: 1, dismissed: 1, verified: 0 });
    expect(await bench.store.listItems()).toEqual([]);
    const closed = await bench.store.getItem(item.id);
    expect(closed).toMatchObject({
      status: "closed",
      closure: { how: "premise-refuted" },
    });
    expect(closed?.closure?.evidence).toContain(
      "The URL answered 200 OK from this host.",
    );
    expect(closed?.verification).toBe("refuted");

    const [event] = await bench.store.listEvents();
    expect(event).toMatchObject({
      kind: "item-closed",
      threadId: "thr-1",
      itemId: item.id,
    });
    expect(event?.reason).toContain("the claim does not hold");
    expect(event?.reason).toContain("The URL answered 200 OK from this host.");
  });
});

describe("given a claim the verifier could not check", () => {
  it("then the item is dismissed saying what the check could not confirm", async () => {
    const bench = createBench([
      verdict("inconclusive", "The host is private and I have no credentials."),
    ]);
    const item = await bench.claim();

    await bench.verifier.verifyPending();

    const closed = await bench.store.getItem(item.id);
    expect(closed).toMatchObject({
      status: "closed",
      closure: { how: "premise-refuted" },
    });
    const [event] = await bench.store.listEvents();
    expect(event?.reason).toContain("could not confirm");
    expect(event?.reason).toContain("no credentials");
  });
});

describe("given a verifier that answers with something unusable", () => {
  it("then the item stays unverified, is not marked verified, and the failure is retried then given up on", async () => {
    const bench = createBench([
      "I could not reach the host.",
      verdict("maybe", "it sort of works"),
    ]);
    const item = await bench.claim();

    const first = await bench.verifier.verifyPending();
    expect(first).toMatchObject({ failed: 1, verified: 0, dismissed: 0 });
    expect((await bench.store.getItem(item.id))?.verification).toBe(
      "unverified",
    );
    expect(bench.warnings.join("\n")).toContain("no usable verdict");

    const second = await bench.verifier.verifyPending();
    expect(second).toMatchObject({ failed: 1 });
    expect((await bench.store.getItem(item.id))?.status).toBe("open");

    const third = await bench.verifier.verifyPending();
    expect(third).toMatchObject({ failed: 0, skipped: 1 });
    expect(bench.requests).toHaveLength(2);
    expect((await bench.store.getItem(item.id))?.verification).toBe(
      "unverified",
    );
  });
});

describe("given items that rest on nothing about the world", () => {
  it("then an ask, an offer, a your-task, a status line and a pull request get no verifier", async () => {
    const bench = createBench([]);
    for (const kind of ["ask", "offer", "your-task", "status", "pr"] as const) {
      await bench.store.createItem({
        threadId: "thr-1",
        kind,
        text: `A ${kind} with no premise.`,
      });
    }

    const report = await bench.verifier.verifyPending();

    expect(report).toEqual({
      claims: 0,
      verified: 0,
      dismissed: 0,
      failed: 0,
      skipped: 0,
    });
    expect(bench.requests).toEqual([]);
    expect(
      (await bench.store.listItems()).map((item) => item.verification),
    ).toEqual([
      "unverified",
      "unverified",
      "unverified",
      "unverified",
      "unverified",
    ]);
  });
});

describe("given the same claim read by more than one extraction", () => {
  it("then concurrent passes spawn one verifier and the settled claim is never checked twice", async () => {
    const bench = createBench([verdict("verified", "503 confirmed.")]);
    const item = await bench.claim();

    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: (() => void) | undefined;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    bench.hooks.onCheck = async () => {
      started?.();
      await held;
    };

    const first = bench.verifier.verifyPending();
    const second = bench.verifier.verifyPending();
    await running;
    release?.();
    const [firstReport, secondReport] = await Promise.all([first, second]);

    expect(firstReport).toMatchObject({ verified: 1, skipped: 0 });
    expect(secondReport).toMatchObject({ verified: 0, skipped: 1 });
    expect(bench.requests).toHaveLength(1);

    const again = await bench.verifier.verifyPending();
    expect(again).toMatchObject({ verified: 0, skipped: 1 });
    expect(bench.requests).toHaveLength(1);
    expect((await bench.store.getItem(item.id))?.verification).toBe("verified");
  });

  it("then a rewritten claim is checked again", async () => {
    const bench = createBench([
      verdict("verified", "503 confirmed."),
      verdict("refuted", "It answers 200 OK now."),
    ]);
    const item = await bench.claim();
    await bench.verifier.verifyPending();

    await bench.store.updateItem(item.id, {
      premise: "the staging health URL is still broken",
      verification: "unverified",
    });

    const report = await bench.verifier.verifyPending();

    expect(report).toMatchObject({ claims: 1, dismissed: 1 });
    expect(bench.requests).toHaveLength(2);
    expect(bench.requests[1]?.prompt).toContain(
      "<claim>the staging health URL is still broken</claim>",
    );
  });

  it("then a claim rewritten while its check runs is not settled by the stale verdict", async () => {
    const bench = createBench([verdict("refuted", "It answers 200 OK now.")]);
    const item = await bench.claim();
    bench.hooks.onCheck = async () => {
      await bench.store.updateItem(item.id, {
        premise: "the staging health URL is still broken",
        verification: "unverified",
      });
    };

    const report = await bench.verifier.verifyPending();

    expect(report).toMatchObject({ dismissed: 0, verified: 0, skipped: 1 });
    const untouched = await bench.store.getItem(item.id);
    expect(untouched).toMatchObject({
      status: "open",
      verification: "unverified",
      premise: "the staging health URL is still broken",
    });
    expect(untouched?.verificationEvidence).toBeUndefined();
    expect(
      (await bench.store.listEvents()).filter(
        (event) => event.kind !== "item-created",
      ),
    ).toEqual([]);
  });
});

describe("given a verification a previous process left half done", () => {
  it("then the item is checked again instead of spinning forever", async () => {
    const bench = createBench([verdict("verified", "503 confirmed.")]);
    const item = await bench.claim();
    await bench.store.updateItem(item.id, { verification: "verifying" });

    const report = await bench.verifier.verifyPending();

    expect(report).toMatchObject({ claims: 1, verified: 1 });
    expect(bench.requests).toHaveLength(1);
    expect(bench.warnings.join("\n")).toContain("left unfinished");
    expect((await bench.store.getItem(item.id))?.verification).toBe("verified");
  });
});

describe("given a verifier thread that fails", () => {
  it("then the item goes back to unverified and the next pass tries once more", async () => {
    const bench = createBench([
      new Error("provider overloaded"),
      verdict("verified", "503 confirmed."),
    ]);
    const item = await bench.claim();

    const first = await bench.verifier.verifyPending();
    expect(first).toMatchObject({ failed: 1 });
    expect(bench.warnings.join("\n")).toContain("provider overloaded");
    expect((await bench.store.getItem(item.id))?.verification).toBe(
      "unverified",
    );

    const second = await bench.verifier.verifyPending();
    expect(second).toMatchObject({ verified: 1 });
    expect(bench.requests).toHaveLength(2);
    expect((await bench.store.getItem(item.id))?.verification).toBe("verified");
  });

  it("then a verifier that keeps failing is not spawned over and over", async () => {
    const bench = createBench([new Error("timed out"), new Error("timed out")], {
      maxAttempts: 2,
    });
    await bench.claim();

    await bench.verifier.verifyPending();
    await bench.verifier.verifyPending();
    const third = await bench.verifier.verifyPending();

    expect(third).toMatchObject({ failed: 0, skipped: 1 });
    expect(bench.requests).toHaveLength(2);
  });
});

describe("given several claims to check at once", () => {
  it("then each one is checked and settled on its own", async () => {
    const bench = createBench(
      [
        verdict("verified", "503 confirmed."),
        verdict("refuted", "It answers 200 OK now."),
        verdict("inconclusive", "The host is private."),
      ],
      { concurrency: 2 },
    );
    const confirmed = await bench.claim({ text: "One." });
    const refuted = await bench.claim({ text: "Two." });
    const unclear = await bench.claim({ text: "Three." });

    const report = await bench.verifier.verifyPending();

    expect(report).toMatchObject({
      claims: 3,
      verified: 1,
      dismissed: 2,
      failed: 0,
    });
    expect((await bench.store.getItem(confirmed.id))?.verification).toBe(
      "verified",
    );
    expect((await bench.store.getItem(refuted.id))?.status).toBe("closed");
    expect((await bench.store.getItem(unclear.id))?.status).toBe("closed");
  });
});

describe("given a shelved thread's claim", () => {
  it("then a verification pass spawns no verifier, settles nothing and pushes nothing", async () => {
    const parked = new Set(["thr-1"]);
    const bench = createBench(
      [verdict("refuted", "The staging health URL answers 200.")],
      { shelved: async () => parked },
    );
    const item = await bench.claim({
      threadId: "thr-1",
      kind: "ask",
      blocking: true,
    });

    const report = await bench.verifier.verifyPending();

    expect(report).toEqual({
      claims: 0,
      verified: 0,
      dismissed: 0,
      failed: 0,
      skipped: 0,
    });
    expect(bench.requests).toEqual([]);
    const parkedItem = await bench.store.getItem(item.id);
    expect(parkedItem).toMatchObject({
      status: "open",
      verification: "unverified",
    });
    expect(parkedItem?.closure).toBeUndefined();
    expect(
      (await bench.store.listEvents()).filter(
        (event) => event.kind !== "item-created",
      ),
    ).toEqual([]);
  });

  it("then a check that settles after the thread was shelved leaves the claim unsettled", async () => {
    const parked = new Set<string>();
    const bench = createBench(
      [verdict("refuted", "The staging health URL answers 200.")],
      { shelved: async () => parked },
    );
    const item = await bench.claim({ threadId: "thr-1", kind: "find" });
    bench.hooks.onCheck = async () => {
      parked.add("thr-1");
    };

    const report = await bench.verifier.verifyPending();

    expect(bench.requests).toHaveLength(1);
    expect(report.skipped).toBe(1);
    const unsettled = await bench.store.getItem(item.id);
    expect(unsettled).toMatchObject({
      status: "open",
      verification: "unverified",
    });
    expect(unsettled?.closure).toBeUndefined();
  });

  it("then unshelving it lets the same pass check it again", async () => {
    const parked = new Set(["thr-1"]);
    const bench = createBench(
      [verdict("verified", "The staging health URL returns 503.")],
      { shelved: async () => parked },
    );
    const item = await bench.claim();

    await bench.verifier.verifyPending();
    expect(bench.requests).toEqual([]);

    parked.clear();
    const report = await bench.verifier.verifyPending();

    expect(report).toMatchObject({ claims: 1, verified: 1 });
    expect(bench.requests).toHaveLength(1);
    expect((await bench.store.getItem(item.id))?.verification).toBe("verified");
  });
});

describe("given a verifier that runs out of its window", () => {
  it("then the claim keeps evidence of the stop and stays honestly unverified without a push", async () => {
    const bench = createBench([
      new VerifierTimeoutError({
        timeoutMs: 600_000,
        partial: "",
        retryPending: false,
      }),
    ]);
    const item = await bench.claim({ kind: "ask", blocking: true });
    await bench.store.updateItem(item.id, { notifyPending: true });

    const report = await bench.verifier.verifyPending();

    expect(report).toEqual({
      claims: 1,
      verified: 0,
      dismissed: 0,
      failed: 1,
      skipped: 0,
    });
    const settled = await bench.store.getItem(item.id);
    expect(settled).toMatchObject({
      status: "open",
      verification: "unverified",
    });
    expect(settled?.verificationEvidence).toContain(
      "still working after 10 min",
    );
    expect(settled?.closure).toBeUndefined();
    expect(
      (await bench.store.listEvents()).filter(
        (event) => event.kind !== "item-created",
      ),
    ).toEqual([]);
    expect(bench.pushed).toEqual([]);
    expect(bench.warnings.join("\n")).toContain("still working after 10 min");
  });

  it("then the claim is not spawned over and over after that window is spent", async () => {
    const bench = createBench([
      new VerifierTimeoutError({
        timeoutMs: 600_000,
        partial: "the page was still loading",
        retryPending: false,
      }),
    ]);
    const item = await bench.claim();

    await bench.verifier.verifyPending();
    const again = await bench.verifier.verifyPending();
    const third = await bench.verifier.verifyPending();

    expect(again).toMatchObject({ failed: 0, skipped: 1 });
    expect(third).toMatchObject({ failed: 0, skipped: 1 });
    expect(bench.requests).toHaveLength(1);
    const settled = await bench.store.getItem(item.id);
    expect(settled?.verification).toBe("unverified");
    expect(settled?.verificationEvidence).toContain("the page was still loading");
    expect(bench.pushed).toEqual([]);
  });

  it("then a window lost while a provider retry was pending is tried once more", async () => {
    const bench = createBench([
      new VerifierTimeoutError({
        timeoutMs: 600_000,
        partial: "",
        retryPending: true,
      }),
      verdict("verified", "503 confirmed on the second visit."),
    ]);
    const item = await bench.claim();

    const first = await bench.verifier.verifyPending();
    expect(first).toMatchObject({ failed: 1 });

    const second = await bench.verifier.verifyPending();
    expect(second).toMatchObject({ verified: 1 });
    expect(bench.requests).toHaveLength(2);
    expect((await bench.store.getItem(item.id))?.verification).toBe("verified");
    expect(bench.pushed).toEqual([item.id]);
  });
});

describe("given a claim a killed process left verifying", () => {
  it("then the restart settles it to unverified with evidence, spawns nothing and pushes nothing", async () => {
    const bench = createBench([]);
    const item = await bench.claim({ kind: "ask", blocking: true });
    await bench.store.updateItem(item.id, {
      verification: "verifying",
      notifyPending: true,
    });

    bench.advanceMs(STALE_AFTER_MS + 60_000);
    const report = await bench.verifier.recoverStalled();

    expect(report).toEqual({ reset: 1, kept: 0 });
    const settled = await bench.store.getItem(item.id);
    expect(settled).toMatchObject({
      status: "open",
      verification: "unverified",
    });
    expect(settled?.verificationEvidence).toContain(
      "a previous run stopped while it was checking this",
    );
    expect(settled?.verificationEvidence).toContain("after 20 min");
    expect(settled?.closure).toBeUndefined();
    expect(
      (await bench.store.listEvents()).filter(
        (event) => event.kind !== "item-created",
      ),
    ).toEqual([]);
    expect(bench.pushed).toEqual([]);
    expect(bench.requests).toEqual([]);
    expect(bench.warnings.join("\n")).toContain("went back to unverified");
  });

  it("then a check that may still be running is left alone", async () => {
    const bench = createBench([]);
    const item = await bench.claim();
    await bench.store.updateItem(item.id, { verification: "verifying" });

    bench.advanceMs(STALE_AFTER_MS - 60_000);
    const report = await bench.verifier.recoverStalled();

    expect(report).toEqual({ reset: 0, kept: 1 });
    const untouched = await bench.store.getItem(item.id);
    expect(untouched).toMatchObject({ verification: "verifying" });
    expect(untouched?.verificationEvidence).toBeUndefined();
    expect(bench.warnings).toEqual([]);
    expect(bench.pushed).toEqual([]);
  });

  it("then the recovered claim is checked again by the next pass", async () => {
    const bench = createBench([verdict("verified", "503 confirmed after restart.")]);
    const item = await bench.claim();
    await bench.store.updateItem(item.id, { verification: "verifying" });
    bench.advanceMs(STALE_AFTER_MS + 60_000);

    await bench.verifier.recoverStalled();
    const report = await bench.verifier.verifyPending();

    expect(report).toMatchObject({ claims: 1, verified: 1, skipped: 0 });
    expect(bench.requests).toHaveLength(1);
    const settled = await bench.store.getItem(item.id);
    expect(settled).toMatchObject({
      verification: "verified",
      verificationEvidence: "503 confirmed after restart.",
    });
    expect(bench.pushed).toEqual([item.id]);
  });

  it("then a claim that is already settled is not disturbed", async () => {
    const bench = createBench([]);
    const verified = await bench.claim({ text: "One." });
    const closed = await bench.claim({ text: "Two." });
    await bench.store.updateItem(verified.id, { verification: "verified" });
    await bench.store.closeItem(closed.id, { how: "moot" });

    bench.advanceMs(STALE_AFTER_MS * 2);
    const report = await bench.verifier.recoverStalled();

    expect(report).toEqual({ reset: 0, kept: 0 });
    expect((await bench.store.getItem(verified.id))?.verification).toBe(
      "verified",
    );
    expect((await bench.store.getItem(closed.id))?.status).toBe("closed");
  });
});

describe("given a claim rewritten while its check is failing", () => {
  it("then the failure is dropped instead of becoming the new claim's evidence", async () => {
    const bench = createBench([new Error("provider overloaded")]);
    const item = await bench.claim({ kind: "ask", blocking: true });
    await bench.store.updateItem(item.id, { notifyPending: true });
    bench.hooks.onCheck = async () => {
      await bench.store.updateItem(item.id, {
        premise: "the staging health URL is slow now",
        verification: "unverified",
      });
    };

    const report = await bench.verifier.verifyPending();

    expect(report).toEqual({
      claims: 1,
      verified: 0,
      dismissed: 0,
      failed: 0,
      skipped: 1,
    });
    const rewritten = await bench.store.getItem(item.id);
    expect(rewritten).toMatchObject({
      status: "open",
      verification: "unverified",
      premise: "the staging health URL is slow now",
    });
    expect(rewritten?.verificationEvidence).toBeUndefined();
    expect(
      (await bench.store.listEvents()).filter(
        (event) => event.kind !== "item-created",
      ),
    ).toEqual([]);
    expect(bench.pushed).toEqual([]);
    expect(bench.warnings.join("\n")).toContain(
      "finished after the claim changed",
    );
    expect(bench.warnings.join("\n")).not.toContain("provider overloaded");
  });

  it("then a spent window on the old claim leaves no stop evidence on the new one", async () => {
    const bench = createBench([
      new VerifierTimeoutError({
        timeoutMs: 600_000,
        partial: "the page was still loading",
        retryPending: false,
      }),
    ]);
    const item = await bench.claim({ kind: "ask", blocking: true });
    await bench.store.updateItem(item.id, { notifyPending: true });
    bench.hooks.onCheck = async () => {
      await bench.store.updateItem(item.id, {
        premise: "the staging health URL is slow now",
        verification: "unverified",
      });
    };

    const report = await bench.verifier.verifyPending();

    expect(report).toMatchObject({ failed: 0, skipped: 1 });
    const rewritten = await bench.store.getItem(item.id);
    expect(rewritten?.verification).toBe("unverified");
    expect(rewritten?.verificationEvidence).toBeUndefined();
    expect(bench.pushed).toEqual([]);
    expect(bench.warnings.join("\n")).not.toContain("still working after");
  });

  it("then a claim that was settled by hand before the failure lands keeps its own state", async () => {
    const bench = createBench([new Error("the host went away")]);
    const item = await bench.claim();
    bench.hooks.onCheck = async () => {
      await bench.store.closeItem(item.id, { how: "handled" });
    };

    const report = await bench.verifier.verifyPending();

    expect(report).toMatchObject({ failed: 0, skipped: 1 });
    const settled = await bench.store.getItem(item.id);
    expect(settled).toMatchObject({
      status: "closed",
      closure: { how: "handled" },
    });
    expect(settled?.verification).toBe("unverified");
    expect(bench.pushed).toEqual([]);
  });
});
