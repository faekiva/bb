import type { Item } from "../store/types.js";
import {
  type FilingDestination,
  FORGE_LABELS,
  type Forge,
  type ForgeDestination,
  type PlanDestination,
} from "./types.js";

export const NO_PLAN_LABEL = "no plan";

export interface SubstratePlans {
  readonly root: string;
  readonly plans: readonly { slug: string; nodes: readonly string[] }[];
}

export interface FilingRepo {
  readonly root: string;
  readonly forge: Forge | null;
  readonly host: string | null;
  readonly repo: string | null;
  readonly problem?: string | null;
}

export const STORE_STATES = ["reachable", "unreachable", "unknown"] as const;
export type StoreState = (typeof STORE_STATES)[number];

export interface FilingStoreState {
  readonly state: StoreState;
  readonly reason: string | null;
}

export interface FilingWorld {
  readonly hostId: string;
  readonly workspacePath: string;
  readonly substrate: SubstratePlans | null;
  readonly repo: FilingRepo | null;
  readonly store: FilingStoreState;
}

export type FilingFind = Pick<Item, "text" | "detail" | "premise">;

const WORD = /[\p{L}\p{N}_-]/u;

export function mentions(text: string, needle: string): boolean {
  if (needle === "") return false;
  const haystack = text.toLowerCase();
  const target = needle.toLowerCase();
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(target, from);
    if (at < 0) return false;
    const before = at === 0 ? "" : (haystack[at - 1] ?? "");
    const after = haystack.slice(at + target.length)[0] ?? "";
    const leftOk = before === "" || !WORD.test(before);
    const rightOk = after === "" || !WORD.test(after);
    if (leftOk && rightOk) return true;
    from = at + 1;
  }
}

export function findText(find: FilingFind): string {
  return [find.text, find.detail ?? "", find.premise ?? ""].join("\n");
}

export interface PlanMatch {
  readonly plan: string;
  readonly node: string;
}

export function matchPlan(
  substrate: SubstratePlans,
  find: FilingFind,
): PlanMatch | null {
  const text = findText(find);
  const named = substrate.plans.filter((plan) => mentions(text, plan.slug));
  if (named.length !== 1) return null;
  const [plan] = named;
  if (plan === undefined) return null;
  const nodes = plan.nodes.filter((node) => mentions(text, node));
  if (nodes.length !== 1) return null;
  const [node] = nodes;
  if (node === undefined) return null;
  return { plan: plan.slug, node };
}

export function forgeDestinationLabel(
  forge: Forge,
  host: string,
  repo: string,
): string {
  const where = forge === "github" ? repo : `${host}/${repo}`;
  return `${FORGE_LABELS[forge]} issue on ${where}`;
}

function forgeDestination(
  world: FilingWorld,
  forge: Forge,
  host: string,
  repo: string,
  because: string,
): ForgeDestination {
  return {
    kind: "forge",
    hostId: world.hostId,
    path: world.workspacePath,
    forge,
    host,
    repo,
    because,
    label: forgeDestinationLabel(forge, host, repo),
  };
}

function planDestination(
  world: FilingWorld,
  root: string,
  match: PlanMatch,
): PlanDestination {
  return {
    kind: "plan",
    hostId: world.hostId,
    root,
    plan: match.plan,
    node: match.node,
    label: `${match.plan}/${match.node}`,
  };
}

export function destinationFor(
  find: FilingFind,
  world: FilingWorld | null,
  noWorldReason?: string,
): FilingDestination {
  if (world === null) {
    return {
      kind: "unavailable",
      reason: noWorldReason ?? "this thread has no workspace to file from",
    };
  }
  const { store, repo, substrate } = world;
  if (store.state !== "reachable") {
    const why =
      store.reason ??
      (store.state === "unreachable"
        ? "the workflow store is unreachable"
        : "it is unknown whether the workflow store is reachable");
    if (store.state !== "unreachable") {
      return {
        kind: "unavailable",
        reason: `cannot tell where to file it: ${why}`,
      };
    }
    if (
      repo === null ||
      repo.forge === null ||
      repo.host === null ||
      repo.repo === null
    ) {
      return {
        kind: "unavailable",
        reason:
          repo?.problem ??
          "the workflow store is unreachable and the workspace's repository has no forge remote to file an issue on",
      };
    }
    return forgeDestination(world, repo.forge, repo.host, repo.repo, why);
  }
  if (substrate === null) {
    return {
      kind: "unavailable",
      reason:
        "the workflow store is reachable but no checkout holding .agents/plans and apps/workflow-substrate was found; set the workflow-substrate checkout in the plugin settings",
    };
  }
  const match = matchPlan(substrate, find);
  if (match !== null) {
    return planDestination(world, substrate.root, match);
  }
  return {
    kind: "no-plan",
    hostId: world.hostId,
    root: substrate.root,
    label: NO_PLAN_LABEL,
  };
}
