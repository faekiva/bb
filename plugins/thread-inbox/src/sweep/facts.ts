import { errorMessage } from "../errors.js";
import type { WorkspaceSource } from "../filing/workspaces.js";
import type { ChangelogEvent, InboxStore, Item } from "../store/types.js";
import type { GitFacts } from "./git.js";
import type { GitCommit, WorkspaceState } from "./host-contract.js";
import type { SweepThread } from "./threads.js";

const MAX_PROBE_PATHS = 20;
const MAX_LATER_THREADS = 5;
const MAX_EVENTS = 200;
const MAX_DESCENDANTS = 8;
const DEFAULT_LOOKBACK_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface LaterThread {
  threadId: string;
  title: string;
  at: string;
}

export interface PathProbe {
  path: string;
  exists: boolean;
}

export interface DescendantFacts {
  threadId: string;
  title: string;
  items: readonly Item[];
  workspace: WorkspaceState | null;
}

export interface ThreadFacts {
  thread: SweepThread;
  items: readonly Item[];
  descendants: readonly DescendantFacts[];
  workspace: WorkspaceState | null;
  landed: readonly GitCommit[];
  paths: readonly PathProbe[];
  laterThreads: readonly LaterThread[];
  events: readonly ChangelogEvent[];
}

export interface FactsInput {
  thread: SweepThread;
  items: readonly Item[];
  descendants: readonly { threadId: string; title: string }[];
  descendantItems: ReadonlyMap<string, readonly Item[]>;
}

export interface SweepFactsSource {
  gather(input: FactsInput, options?: FactsOptions): Promise<ThreadFacts>;
}

export interface FactsOptions {
  search?: boolean;
}

export interface LaterThreadSearch {
  search(query: string): Promise<LaterThread[]>;
}

export interface LocatedWorkspace {
  hostId: string;
  path: string;
}

export interface WorkspaceReader {
  locate(threadId: string): Promise<LocatedWorkspace | null>;
  state(threadId: string): Promise<WorkspaceState | null>;
}

export interface WorkspaceReaderDeps {
  workspaces: Pick<WorkspaceSource, "workspaceFor">;
  git: GitFacts;
  log?: { warn(message: string): void };
}

export function createWorkspaceReader(deps: WorkspaceReaderDeps): WorkspaceReader {
  const locate = async (threadId: string): Promise<LocatedWorkspace | null> => {
    try {
      const workspace = await deps.workspaces.workspaceFor(threadId);
      if (workspace === null) return null;
      return { hostId: workspace.hostId, path: workspace.path };
    } catch (error: unknown) {
      deps.log?.warn(
        `thread-inbox could not read ${threadId}'s checkout: ${errorMessage(error)}`,
      );
      return null;
    }
  };

  return {
    locate,

    async state(threadId) {
      const located = await locate(threadId);
      if (located === null) return null;
      try {
        return await deps.git.workspace(located);
      } catch (error: unknown) {
        deps.log?.warn(
          `thread-inbox could not read ${threadId}'s git state: ${errorMessage(error)}`,
        );
        return {
          path: located.path,
          root: null,
          branch: null,
          defaultBranch: null,
          uncommitted: [],
          uncommittedDiff: "",
          unpushed: [],
          problem: `the checkout could not be read: ${errorMessage(error)}`,
        };
      }
    },
  };
}

const STOP_WORDS = new Set([
  "about",
  "after",
  "again",
  "also",
  "because",
  "before",
  "could",
  "should",
  "there",
  "these",
  "thing",
  "would",
  "which",
  "while",
  "where",
  "their",
  "them",
  "then",
  "this",
  "that",
  "with",
  "your",
  "from",
  "have",
  "into",
  "just",
  "make",
  "only",
  "some",
  "still",
  "than",
  "when",
]);

const PATHLIKE = /(?:^|[\s("'`])([\w.-]+(?:\/[\w.-]+)+)/gu;

export function probePathsOf(items: readonly Item[]): string[] {
  const found = new Set<string>();
  for (const item of items) {
    for (const entry of `${item.text}\n${item.detail ?? ""}`.matchAll(
      PATHLIKE,
    )) {
      const path = entry[1]?.replace(/[.,;:)]+$/u, "") ?? "";
      if (path === "" || path.length > 200) continue;
      found.add(path);
      if (found.size >= MAX_PROBE_PATHS) return [...found];
    }
  }
  return [...found];
}

export function searchQueryOf(items: readonly Item[]): string | null {
  const words = new Set<string>();
  for (const item of items) {
    const text = `${item.text} ${item.detail ?? ""}`.toLowerCase();
    for (const word of text.split(/[^a-z0-9]+/u)) {
      if (word.length < 5) continue;
      if (STOP_WORDS.has(word)) continue;
      words.add(word);
      if (words.size >= 6) return [...words].join(" ");
    }
  }
  return words.size === 0 ? null : [...words].join(" ");
}

export function sinceOf(
  items: readonly Item[],
  descendants: ReadonlyMap<string, readonly Item[]>,
  now: Date,
): Date {
  let oldest = now.getTime();
  const consider = (item: Item): void => {
    const at = Date.parse(item.createdAt);
    if (!Number.isNaN(at) && at < oldest) oldest = at;
  };
  for (const item of items) consider(item);
  for (const entries of descendants.values()) {
    for (const item of entries) consider(item);
  }
  const floor = now.getTime() - DEFAULT_LOOKBACK_DAYS * DAY_MS;
  return new Date(Math.min(Math.max(oldest, floor), now.getTime()));
}

export interface FactsDeps {
  reader: WorkspaceReader;
  git: GitFacts;
  later: LaterThreadSearch;
  store: Pick<InboxStore, "listEvents">;
  log?: { warn(message: string): void };
  now?: () => Date;
}

export function createSweepFacts(deps: FactsDeps): SweepFactsSource {
  const now = deps.now ?? (() => new Date());

  return {
    async gather(input, options) {
      const at = now();
      const since = sinceOf(input.items, input.descendantItems, at);
      const workspace = await deps.reader.state(input.thread.id);

      const descendants: DescendantFacts[] = [];
      for (const descendant of input.descendants.slice(0, MAX_DESCENDANTS)) {
        descendants.push({
          threadId: descendant.threadId,
          title: descendant.title,
          items: input.descendantItems.get(descendant.threadId) ?? [],
          workspace: await deps.reader.state(descendant.threadId),
        });
      }

      let landed: readonly GitCommit[] = [];
      let paths: readonly PathProbe[] = [];
      if (workspace !== null && workspace.problem === null) {
        const located = await deps.reader.locate(input.thread.id);
        if (located !== null) {
          try {
            const read = await deps.git.landedSince({
              hostId: located.hostId,
              path: workspace.root ?? located.path,
              since: since.toISOString(),
              probePaths: probePathsOf(input.items),
            });
            landed = read.commits;
            paths = read.paths;
          } catch (error: unknown) {
            deps.log?.warn(
              `thread-inbox could not read what landed for ${input.thread.id}: ${errorMessage(error)}`,
            );
          }
        }
      }

      let laterThreads: readonly LaterThread[] = [];
      const query = options?.search === false ? null : searchQueryOf(input.items);
      if (query !== null) {
        try {
          laterThreads = (await deps.later.search(query)).filter(
            (entry) => entry.threadId !== input.thread.id,
          );
        } catch (error: unknown) {
          deps.log?.warn(
            `thread-inbox could not search for later threads: ${errorMessage(error)}`,
          );
        }
      }

      let events: readonly ChangelogEvent[] = [];
      try {
        events = (await deps.store.listEvents({ limit: MAX_EVENTS })).filter(
          (event) =>
            event.threadId !== input.thread.id &&
            Date.parse(event.at) >= since.getTime(),
        );
      } catch (error: unknown) {
        deps.log?.warn(
          `thread-inbox could not read the changelog: ${errorMessage(error)}`,
        );
      }

      return {
        thread: input.thread,
        items: input.items,
        descendants,
        workspace,
        landed,
        paths,
        laterThreads: laterThreads.slice(0, MAX_LATER_THREADS),
        events,
      };
    },
  };
}
