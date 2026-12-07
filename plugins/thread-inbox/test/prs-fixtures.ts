import type { PrCheck, PrObservation } from "../src/prs/types.js";

export const PR_URL = "https://mira.example.test/faekiva/monorepo/pulls/12";

export function check(name: string, overrides: Partial<PrCheck> = {}): PrCheck {
  return { name, url: null, summary: null, ...overrides };
}

export function observation(
  overrides: Partial<PrObservation> = {},
): PrObservation {
  const base: PrObservation = {
    forge: "forgejo",
    host: "mira.example.test",
    repo: "faekiva/monorepo",
    number: 12,
    url: PR_URL,
    title: "Add the PRs tab",
    state: "open",
    draft: false,
    branch: "bb/thread-triage-entei",
    baseBranch: "main",
    mergeability: "mergeable",
    mergeState: "unreported",
    checks: { total: 2, passing: 2, failing: [], pending: [] },
    review: "none",
  };
  return Object.assign(base, overrides);
}

export function blockedObservation(
  overrides: Partial<PrObservation> = {},
): PrObservation {
  return observation({
    checks: {
      total: 3,
      passing: 1,
      failing: [check("lint", { summary: "eslint found 2 errors" })],
      pending: [],
    },
    mergeability: "conflicting",
    ...overrides,
  });
}

export function waitingObservation(
  overrides: Partial<PrObservation> = {},
): PrObservation {
  return observation({
    checks: {
      total: 2,
      passing: 0,
      failing: [],
      pending: [check("lint"), check("unit")],
    },
    review: "review-required",
    ...overrides,
  });
}
