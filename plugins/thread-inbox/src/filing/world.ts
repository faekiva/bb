import { errorMessage } from "../errors.js";
import type { FilingHost } from "./host-client.js";
import type { FilingWorld } from "./resolve.js";
import type { WorkspaceSource } from "./workspaces.js";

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

interface Cached {
  readonly at: number;
  readonly lookup: WorldLookup;
}

export function createWorldSource(deps: WorldSourceDeps): WorldSource {
  const now = deps.now ?? Date.now;
  const ttlMs = deps.ttlMs ?? WORLD_TTL_MS;
  const cached = new Map<string, Cached>();
  const inFlight = new Map<string, Promise<WorldLookup>>();

  const inspect = async (threadId: string): Promise<WorldLookup> => {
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
    try {
      const found = await deps.host.inspect({
        hostId: workspace.hostId,
        path: workspace.path,
        substrateDir: await deps.substrateDir(),
      });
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

  return {
    async worldFor(threadId: string): Promise<WorldLookup> {
      const hit = cached.get(threadId);
      if (hit !== undefined && now() - hit.at < ttlMs) return hit.lookup;
      const pending = inFlight.get(threadId);
      if (pending !== undefined) return pending;
      const run = inspect(threadId)
        .then((lookup) => {
          cached.set(threadId, { at: now(), lookup });
          return lookup;
        })
        .finally(() => {
          inFlight.delete(threadId);
        });
      inFlight.set(threadId, run);
      return run;
    },
  };
}
