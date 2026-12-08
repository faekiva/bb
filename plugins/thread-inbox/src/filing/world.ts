import { errorMessage } from "../errors.js";
import type { FilingHost } from "./host-client.js";
import type { FilingWorld } from "./resolve.js";
import type { ThreadWorkspace, WorkspaceSource } from "./workspaces.js";

export interface WorldSourceDeps {
  host: Pick<FilingHost, "inspect">;
  workspaces: WorkspaceSource;
  substrateDir: () => Promise<string | null>;
  log?: { warn(message: string): void };
  now?: () => number;
  ttlMs?: number;
}

export interface WorldLookup {
  readonly world: FilingWorld | null;
  readonly reason: string | null;
}

export interface WorldSource {
  worldFor(threadId: string): Promise<WorldLookup>;
}

export const WORLD_TTL_MS = 30_000;

interface Cached<T> {
  readonly at: number;
  readonly value: T;
}

function memoize<T>(ttlMs: number, now: () => number) {
  const settled = new Map<string, Cached<T>>();
  const inFlight = new Map<string, Promise<T>>();
  return (key: string, load: () => Promise<T>): Promise<T> => {
    const hit = settled.get(key);
    if (hit !== undefined && now() - hit.at < ttlMs) {
      return Promise.resolve(hit.value);
    }
    const running = inFlight.get(key);
    if (running !== undefined) return running;
    const run = load()
      .then((value) => {
        settled.set(key, { at: now(), value });
        return value;
      })
      .finally(() => {
        inFlight.delete(key);
      });
    inFlight.set(key, run);
    return run;
  };
}

function workspaceKey(workspace: ThreadWorkspace): string {
  return `${workspace.hostId}\u0000${workspace.path}`;
}

export function createWorldSource(deps: WorldSourceDeps): WorldSource {
  const now = deps.now ?? Date.now;
  const ttlMs = deps.ttlMs ?? WORLD_TTL_MS;
  const threads = memoize<WorldLookup>(ttlMs, now);
  const inspections = memoize<WorldLookup>(ttlMs, now);

  const inspectWorkspace = async (
    workspace: ThreadWorkspace,
  ): Promise<WorldLookup> => {
    try {
      const found = await deps.host.inspect({
        hostId: workspace.hostId,
        path: workspace.path,
        substrateDir: await deps.substrateDir(),
      });
      if (!found.workspace.present) {
        const reason =
          found.workspace.reason ??
          `its worktree at ${workspace.path} is no longer there`;
        deps.log?.warn(
          `thread-inbox cannot file from ${workspace.path}: ${reason}`,
        );
        return { world: null, reason };
      }
      return {
        world: {
          hostId: workspace.hostId,
          workspacePath: workspace.path,
          substrate: found.substrate,
          repo: found.repo,
          store: found.store,
        },
        reason: null,
      };
    } catch (error: unknown) {
      const reason = errorMessage(error);
      deps.log?.warn(
        `thread-inbox could not inspect ${workspace.path} for filing: ${reason}`,
      );
      return {
        world: {
          hostId: workspace.hostId,
          workspacePath: workspace.path,
          substrate: null,
          repo: null,
          store: { state: "unknown", reason },
        },
        reason: null,
      };
    }
  };

  const load = async (threadId: string): Promise<WorldLookup> => {
    const workspace = await deps.workspaces
      .workspaceFor(threadId)
      .catch((error: unknown) => {
        const reason = errorMessage(error);
        deps.log?.warn(
          `thread-inbox could not read ${threadId}'s workspace: ${reason}`,
        );
        return { reason };
      });
    if (workspace === null) return { world: null, reason: null };
    if ("reason" in workspace) return { world: null, reason: workspace.reason };
    return inspections(workspaceKey(workspace), () => inspectWorkspace(workspace));
  };

  return {
    worldFor(threadId: string): Promise<WorldLookup> {
      return threads(threadId, () => load(threadId));
    },
  };
}
