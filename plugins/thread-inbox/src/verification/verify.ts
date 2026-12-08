import { errorMessage } from "../errors.js";
import type { VerifiedPushes } from "../notifications/verified.js";
import type { InboxStore, Item } from "../store/types.js";
import { claimKey, isClaimItem } from "./claim.js";
import {
  buildVerificationPrompt,
  verificationThreadTitle,
} from "./prompt.js";
import type { ClaimVerdict } from "./verdict.js";
import { parseVerdict } from "./verdict.js";
import { isVerifierTimeout, windowText } from "./threads.js";
import type { VerifierThreads } from "./threads.js";

const DEFAULT_MAX_ATTEMPTS = 2;
const DEFAULT_CONCURRENCY = 3;
const MAX_EVIDENCE_CHARS = 400;

export interface VerificationLogger {
  warn(message: string): void;
}

export interface ClaimVerifierDeps {
  store: InboxStore;
  threads: VerifierThreads;
  log: VerificationLogger;
  changed?: () => void;
  pushes?: VerifiedPushes;
  shelved?: () => Promise<ReadonlySet<string>>;
  maxAttempts?: number;
  concurrency?: number;
  now?: () => number;
}

export type ClaimCheckOutcome = "verified" | "dismissed" | "failed" | "skipped";

export interface VerificationReport {
  claims: number;
  verified: number;
  dismissed: number;
  failed: number;
  skipped: number;
}

export interface StalledVerifications {
  reset: number;
  kept: number;
}

export interface ClaimVerifier {
  verifyPending(): Promise<VerificationReport>;
  recoverStalled(): Promise<StalledVerifications>;
  start(): void;
}

export function createClaimVerifier(deps: ClaimVerifierDeps): ClaimVerifier {
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const concurrency = deps.concurrency ?? DEFAULT_CONCURRENCY;
  const now = deps.now ?? Date.now;
  const inFlight = new Set<string>();
  const attempts = new Map<string, number>();

  const announce = (): void => {
    deps.changed?.();
  };

  const abandonedAfterMs = (): number =>
    Math.max(1, deps.threads.timeoutMs) * Math.max(1, maxAttempts);

  const abandonedEvidence = (afterMs: number): string =>
    clampEvidence(
      `a previous run stopped while it was checking this, so the check was abandoned after ${windowText(afterMs)}`,
    );

  const parked = async (threadId: string): Promise<boolean> => {
    if (deps.shelved === undefined) return false;
    try {
      return (await deps.shelved()).has(threadId);
    } catch (error: unknown) {
      deps.log.warn(
        `premise checks could not read which threads are shelved: ${errorMessage(error)}`,
      );
      return false;
    }
  };

  const stillClaims = async (item: Item): Promise<boolean> => {
    const current = await deps.store.getItem(item.id);
    if (current === undefined || current.status !== "open") return false;
    return (current.premise ?? "").trim() === (item.premise ?? "").trim();
  };

  const settle = async (
    item: Item,
    verdict: ClaimVerdict,
  ): Promise<ClaimCheckOutcome> => {
    if (!(await stillClaims(item))) return "skipped";
    if (await parked(item.threadId)) {
      await deps.store
        .updateItem(item.id, {
          verification: "unverified",
          verificationEvidence: null,
        })
        .catch(() => undefined);
      deps.log.warn(
        `premise check for ${item.id} in ${item.threadId} settled while the thread was shelved; leaving it unsettled`,
      );
      return "skipped";
    }
    if (verdict.verdict === "verified") {
      const settled = await deps.store.updateItem(item.id, {
        verification: "verified",
        verificationEvidence: verdict.evidence,
      });
      await deps.pushes?.push(settled.id);
      return "verified";
    }
    if (verdict.verdict === "refuted") {
      await deps.store.updateItem(item.id, { verification: "refuted" });
    }
    await deps.store.closeItem(item.id, {
      how: "premise-refuted",
      evidence: dismissalReason(verdict),
    });
    return "dismissed";
  };

  const check = async (item: Item): Promise<ClaimCheckOutcome> => {
    const key = claimKey(item);
    if (item.verification === "verifying") {
      deps.log.warn(
        `premise check for ${item.id} in ${item.threadId} was left unfinished; checking it again`,
      );
      await deps.store.updateItem(item.id, {
        verification: "unverified",
        verificationEvidence: null,
      });
    }
    await deps.store.updateItem(item.id, {
      verification: "verifying",
      verificationEvidence: null,
    });
    announce();

    let output: string;
    try {
      output = await deps.threads.check({
        threadId: item.threadId,
        itemId: item.id,
        title: verificationThreadTitle(item),
        prompt: buildVerificationPrompt({ item }),
      });
    } catch (error: unknown) {
      if (isVerifierTimeout(error) && !error.retryPending) {
        return fail(key, item, error.message, {
          evidence: clampEvidence(error.message),
          terminal: true,
        });
      }
      return fail(key, item, errorMessage(error));
    }

    const verdict = parseVerdict(output);
    if (verdict === undefined) {
      return fail(key, item, "the verifier returned no usable verdict");
    }

    attempts.delete(key);
    const outcome = await settle(item, verdict);
    announce();
    return outcome;
  };

  const fail = async (
    key: string,
    item: Item,
    reason: string,
    options: { evidence?: string; terminal?: boolean } = {},
  ): Promise<ClaimCheckOutcome> => {
    if (!(await stillClaims(item))) {
      const current = await deps.store.getItem(item.id).catch(() => undefined);
      if (
        current?.status === "closed" &&
        current.verification === "verifying"
      ) {
        await deps.store
          .updateItem(current.id, {
            verification: "unverified",
            verificationEvidence: null,
          })
          .catch(() => undefined);
      }
      deps.log.warn(
        `premise check for ${item.id} in ${item.threadId} finished after the claim changed; its result was dropped`,
      );
      announce();
      return "skipped";
    }
    attempts.set(
      key,
      options.terminal === true
        ? Math.max(1, maxAttempts)
        : (attempts.get(key) ?? 0) + 1,
    );
    await deps.store
      .updateItem(item.id, {
        verification: "unverified",
        verificationEvidence: options.evidence ?? null,
      })
      .catch(() => undefined);
    deps.log.warn(`premise check for ${item.id} in ${item.threadId}: ${reason}`);
    announce();
    return "failed";
  };

  const begin = (item: Item): Promise<ClaimCheckOutcome> | undefined => {
    const key = claimKey(item);
    if (inFlight.has(key)) return undefined;
    if (item.verification === "verified") return undefined;
    if ((attempts.get(key) ?? 0) >= maxAttempts) return undefined;
    inFlight.add(key);
    return check(item).finally(() => {
      inFlight.delete(key);
    });
  };

  const verifyPending = async (): Promise<VerificationReport> => {
    const report: VerificationReport = {
      claims: 0,
      verified: 0,
      dismissed: 0,
      failed: 0,
      skipped: 0,
    };
    await deps.pushes?.flush();
    const open = await deps.store.listItems({ status: "open" });
    const shelved = deps.shelved === undefined ? null : await deps.shelved().catch(() => null);
    const claims = open
      .filter(isClaimItem)
      .filter((item) => shelved === null || !shelved.has(item.threadId));
    report.claims = claims.length;

    const queue = [...claims];
    const workers = Array.from(
      { length: Math.max(1, Math.min(concurrency, queue.length)) },
      async () => {
        for (
          let item = queue.shift();
          item !== undefined;
          item = queue.shift()
        ) {
          const running = begin(item);
          if (running === undefined) {
            report.skipped += 1;
            continue;
          }
          const outcome = await running;
          if (outcome === "verified") report.verified += 1;
          else if (outcome === "dismissed") report.dismissed += 1;
          else if (outcome === "failed") report.failed += 1;
          else report.skipped += 1;
        }
      },
    );
    await Promise.all(workers);
    return report;
  };

  const recoverStalled = async (): Promise<StalledVerifications> => {
    const report: StalledVerifications = { reset: 0, kept: 0 };
    const afterMs = abandonedAfterMs();
    const at = now();
    const open = await deps.store.listItems({ status: "open" });
    for (const item of open) {
      if (item.verification !== "verifying") continue;
      const startedAt = Date.parse(item.updatedAt);
      const age = Number.isNaN(startedAt)
        ? Number.POSITIVE_INFINITY
        : at - startedAt;
      if (age < afterMs) {
        report.kept += 1;
        continue;
      }
      const resettable = await deps.store
        .updateItem(item.id, {
          verification: "unverified",
          verificationEvidence: abandonedEvidence(afterMs),
        })
        .then(() => true)
        .catch(() => false);
      if (!resettable) continue;
      report.reset += 1;
    }
    if (report.reset > 0) {
      deps.log.warn(
        `premise checks: ${String(report.reset)} claim${report.reset === 1 ? "" : "s"} a previous run left checking went back to unverified`,
      );
      announce();
    }
    return report;
  };

  return {
    verifyPending,
    recoverStalled,
    start() {
      void verifyPending().catch((error: unknown) => {
        deps.log.warn(`premise checks failed: ${errorMessage(error)}`);
      });
    },
  };
}

function clampEvidence(evidence: string): string {
  return evidence.length <= MAX_EVIDENCE_CHARS
    ? evidence
    : `${evidence.slice(0, MAX_EVIDENCE_CHARS - 1)}…`;
}

function dismissalReason(verdict: ClaimVerdict): string {
  const reason =
    verdict.verdict === "refuted"
      ? `A verifier thread checked this and the claim does not hold: ${verdict.evidence}`
      : `A verifier thread could not confirm this claim: ${verdict.evidence}`;
  return reason.length <= 500 ? reason : `${reason.slice(0, 499)}…`;
}
