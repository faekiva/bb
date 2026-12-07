import { describe, expect, it } from "vitest";
import { actionsFor, classifyPullRequest } from "../src/prs/classify.js";
import {
  blockedObservation,
  check,
  observation,
  waitingObservation,
} from "./prs-fixtures.js";

describe("given a pull request whose checks fail and which conflicts with its base", () => {
  it("then it is blocked, naming the failing check and the conflict", () => {
    const classified = classifyPullRequest(blockedObservation());

    expect(classified.phase).toBe("blocked");
    expect(classified.reasons).toEqual([
      "conflicts with main",
      "1 check is failing (lint)",
    ]);
    expect(classified.detail).toBe(
      "Blocked: conflicts with main; 1 check is failing (lint).",
    );
  });

  it("then Fix check and Resolve conflicts are on offer, Land still is too", () => {
    const actions = actionsFor(blockedObservation());

    expect(actions.map((action) => [action.action, action.enabled])).toEqual([
      ["fix-check", true],
      ["resolve-conflicts", true],
      ["land", true],
    ]);
    expect(actions[0]?.hint).toContain("lint");
    expect(actions[1]?.hint).toContain("main");
  });
});

describe("given a pull request whose checks are still running", () => {
  it("then it is waiting, naming the checks it waits on and the review", () => {
    const classified = classifyPullRequest(waitingObservation());

    expect(classified.phase).toBe("waiting");
    expect(classified.reasons).toEqual([
      "waiting on 2 checks (lint, unit)",
      "waiting on a required review",
    ]);
  });

  it("then only Land is enabled for a clean branch with nothing failing", () => {
    const actions = actionsFor(waitingObservation());

    expect(actions.map((action) => [action.action, action.enabled])).toEqual([
      ["fix-check", false],
      ["resolve-conflicts", false],
      ["land", true],
    ]);
  });
});

describe("given a pull request with green checks, no conflicts and an approval", () => {
  it("then it is ready, saying what it cleared", () => {
    const classified = classifyPullRequest(observation({ review: "approved" }));

    expect(classified.phase).toBe("ready");
    expect(classified.reasons).toEqual([
      "no conflicts with main",
      "2 checks passed",
      "a reviewer approved it",
    ]);
  });
});

describe("given a draft whose reviewer asked for changes", () => {
  it("then the requested changes block it, not the draft state", () => {
    const classified = classifyPullRequest(
      observation({ draft: true, review: "changes-requested" }),
    );

    expect(classified.phase).toBe("blocked");
    expect(classified.reasons).toEqual(["a reviewer asked for changes"]);
  });

  it("then an unreported review state keeps it waiting rather than ready", () => {
    const classified = classifyPullRequest(
      observation({
        review: "unknown",
        checks: { total: 0, passing: 0, failing: [], pending: [] },
      }),
    );

    expect(classified.phase).toBe("waiting");
    expect(classified.reasons).toContain(
      "the forge did not report its review state",
    );
  });
});

describe("given a pull request the forge has not judged mergeable yet", () => {
  it("then it waits on the forge instead of claiming readiness", () => {
    const classified = classifyPullRequest(
      observation({
        mergeability: "unknown",
        checks: { total: 1, passing: 1, failing: [], pending: [] },
      }),
    );

    expect(classified.phase).toBe("waiting");
    expect(classified.reasons[0]).toContain("has not worked out yet");
  });
});

describe("given a draft pull request with a failing check", () => {
  it("then Land is off because a draft cannot be landed", () => {
    const actions = actionsFor(
      observation({
        draft: true,
        checks: { total: 1, passing: 0, failing: [check("lint")], pending: [] },
      }),
    );

    expect(actions.find((action) => action.action === "land")).toMatchObject({
      enabled: false,
      hint: "It has to be marked ready for review first",
    });
  });
});

describe("given a merged pull request", () => {
  it("then it is not presented as ready to act on", () => {
    const classified = classifyPullRequest(observation({ state: "merged" }));

    expect(classified.reasons).toEqual(["it is already merged"]);
  });
});

describe("given a green, approved pull request that the forge still blocks", () => {
  it("then the forge's own block keeps it out of ready, in its own words", () => {
    const classified = classifyPullRequest(
      observation({ mergeState: "blocked", review: "approved" }),
    );

    expect(classified.phase).toBe("blocked");
    expect(classified.reasons).toEqual([
      "the forge reports the merge as blocked",
    ]);
    expect(classified.reasons.join(" ")).not.toMatch(/review|check/u);
  });
});

describe("given a pull request whose base branch has moved ahead", () => {
  it("then it waits for the branch to be updated rather than reading ready", () => {
    const classified = classifyPullRequest(
      observation({ mergeState: "behind" }),
    );

    expect(classified.phase).toBe("waiting");
    expect(classified.reasons).toEqual([
      "its base branch main has moved ahead; the branch needs updating",
    ]);
  });
});

describe("given a forge merge state with no clean meaning", () => {
  it("then an unstable merge and an unknown state each keep it waiting, without inventing a cause", () => {
    const cases = [
      {
        mergeState: "unstable" as const,
        reason: "the forge reports the merge as unstable",
      },
      {
        mergeState: "unknown" as const,
        reason: "the forge has not reported a usable merge state",
      },
    ];

    for (const { mergeState, reason } of cases) {
      const classified = classifyPullRequest(observation({ mergeState }));
      expect(classified.phase).toBe("waiting");
      expect(classified.reasons).toEqual([reason]);
      expect(classified.reasons.join(" ")).not.toMatch(
        /pre-receive|hook|review/u,
      );
    }
  });

  it("then configured merge hooks do not invent activity and do not stop a ready merge", () => {
    const classified = classifyPullRequest(
      observation({ mergeState: "has-hooks" }),
    );

    expect(classified.phase).toBe("ready");
    expect(classified.reasons).toEqual([
      "no conflicts with main",
      "2 checks passed",
    ]);
    expect(classified.reasons.join(" ")).not.toMatch(/hook/u);
  });

  it("then a dirty state is a conflict even when the mergeable flag said otherwise", () => {
    const classified = classifyPullRequest(
      observation({ mergeState: "dirty", mergeability: "mergeable" }),
    );

    expect(classified.phase).toBe("blocked");
    expect(classified.reasons).toEqual(["conflicts with main"]);
  });

  it("then a clean state adds no reason of its own", () => {
    const classified = classifyPullRequest(
      observation({ mergeState: "clean" }),
    );

    expect(classified.phase).toBe("ready");
    expect(classified.reasons).toEqual([
      "no conflicts with main",
      "2 checks passed",
    ]);
  });
});
