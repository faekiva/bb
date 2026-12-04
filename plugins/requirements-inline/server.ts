import {
  cliCommand,
  defineCli,
  experimental_getRelativeHostPath as getRelativeHostPath,
  experimental_joinHostPath as joinHostPath,
  experimental_resolveHostPath as resolveHostPath,
  PluginCliError,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { requirementsInlineRpcContract } from "./contract.js";

const REQUIREMENTS_FILENAME = "requirements.md";
const REALTIME_CHANNEL = "requirements-inline";
const LISTED_FILE_LIMIT = 12;
const TRACKED_FILE_LIMIT = 60;
const READ_FILE_LIMIT = 16;
const DISCOVERY_LIMIT = 1_000;
const DISCOVERY_COOLDOWN_MS = 10_000;
const DISCOVERY_PROBE_CONCURRENCY = 8;
const DISCOVERY_BASELINE_LIMIT = 200;
const FILE_BYTE_LIMIT = 1_000_000;
const EVENT_PAGE_SIZE = "100";
const INITIAL_SCAN_PAGE_LIMIT = 12;
const INCREMENTAL_SCAN_PAGE_LIMIT = 4;
const ITEM_EVENT_TYPES = ["item/started", "item/completed"] as const;
const COMMAND_TOKEN_SEPARATORS = /[\s"'`|&;<>()$=,]+/u;
const COMMAND_GLOB_PATTERN = /[*?[\]]/u;
const READ_TOOL_NAMES: ReadonlySet<string> = new Set(["read"]);
const WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "edit",
  "write",
  "multiedit",
  "apply_patch",
]);
const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

type TouchKind = "read" | "edited" | "touched";

const TOUCH_RANK: Record<TouchKind, number> = {
  touched: 0,
  read: 1,
  edited: 2,
};

type EventRow = Awaited<
  ReturnType<BbPluginApi["sdk"]["threads"]["events"]["list"]>
>[number];
type ItemEventRow = Extract<
  EventRow,
  { type: "item/started" | "item/completed" }
>;
type TimelineItem = ItemEventRow["data"]["item"];

interface Workspace {
  rootPath: string;
  hostId?: string;
}

interface TouchedFile {
  path: string;
  touch: TouchKind;
  touchedAtMs: number;
  sha256: string | null;
}

interface ThreadTouches {
  rootPath: string;
  files: Map<string, TouchedFile>;
  discovered: Map<string, DiscoveredBaseline>;
  newestSeq: number | null;
  threadStartMs: number | null;
  discoveryPending: boolean;
  lastDiscoveryAtMs: number;
}

interface DiscoveredBaseline {
  sha256: string;
  modifiedAtMs: number | null;
}

interface FileText {
  content: string;
  sha256: string;
  modifiedAtMs: number | null;
}

interface RequirementsFile {
  path: string;
  content: string;
  sha256: string;
  touchedAtMs: number;
  touch: TouchKind;
}

interface ItemTouch {
  path: string;
  touch: TouchKind;
  cwd: string | null;
}

type SaveOutcome =
  | { outcome: "saved"; sha256: string }
  | {
      outcome: "conflict";
      currentSha256: string | null;
      content: string | null;
    };

function basename(path: string): string {
  return path.split(/[\\/]/u).at(-1) ?? "";
}

function normalizedRelativePath(path: string): string | null {
  if (path.length === 0 || path.includes("\0") || path.includes("\\")) {
    return null;
  }
  const segments = path.split("/");
  const valid = segments.every(
    (segment) => segment.length > 0 && segment !== "." && segment !== "..",
  );
  return valid ? segments.join("/") : null;
}

function relativeInRoot(
  rootPath: string,
  candidatePath: string,
): string | null {
  const absolute = resolveHostPath({ rootPath, path: candidatePath });
  if (absolute === null) return null;
  const relative = getRelativeHostPath({ rootPath, candidatePath: absolute });
  if (relative === null || relative.length === 0) return null;
  return normalizedRelativePath(relative);
}

function relativeInWorkspace(
  rootPath: string,
  candidatePath: string,
  cwd: string | null,
): string | null {
  const direct = relativeInRoot(rootPath, candidatePath);
  if (direct !== null || cwd === null) return direct;
  const joined = joinHostPath({ rootPath: cwd, relativePath: candidatePath });
  return joined === null ? null : relativeInRoot(rootPath, joined);
}

function commandRequirementPaths(command: string): string[] {
  const paths = new Set<string>();
  for (const token of command.split(COMMAND_TOKEN_SEPARATORS)) {
    const trimmed = token.replace(/[.:]+$/u, "");
    if (trimmed.length === 0 || COMMAND_GLOB_PATTERN.test(trimmed)) continue;
    if (basename(trimmed) !== REQUIREMENTS_FILENAME) continue;
    paths.add(trimmed);
  }
  return [...paths];
}

function itemTouches(item: TimelineItem): ItemTouch[] {
  switch (item.type) {
    case "fileRead":
      return [{ path: item.path, touch: "read", cwd: null }];
    case "fileChange":
      return item.changes.map((change) => ({
        path: change.path,
        touch: "edited" as const,
        cwd: null,
      }));
    case "toolCall": {
      const touch: TouchKind | null = READ_TOOL_NAMES.has(item.tool)
        ? "read"
        : WRITE_TOOL_NAMES.has(item.tool)
          ? "edited"
          : null;
      if (touch === null) return [];
      const path = item.arguments?.path;
      return typeof path === "string" ? [{ path, touch, cwd: null }] : [];
    }
    case "commandExecution":
      return commandRequirementPaths(item.command).map((path) => ({
        path,
        touch: "touched" as const,
        cwd: item.cwd.length === 0 ? null : item.cwd,
      }));
    default:
      return [];
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function forEachConcurrent<T>(
  items: readonly T[],
  concurrency: number,
  run: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workerCount = Math.min(concurrency, items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      const item = items[index];
      if (item === undefined) return;
      await run(item);
    }
  });
  await Promise.all(workers);
}

export default function requirementsInlinePlugin(bb: BbPluginApi): void {
  const threads = new Map<string, ThreadTouches>();

  function pruneTouches(touches: ThreadTouches): void {
    if (touches.files.size <= TRACKED_FILE_LIMIT) return;
    const oldestFirst = [...touches.files.values()].sort(
      (left, right) => left.touchedAtMs - right.touchedAtMs,
    );
    for (const stale of oldestFirst.slice(
      0,
      touches.files.size - TRACKED_FILE_LIMIT,
    )) {
      touches.files.delete(stale.path);
    }
  }

  function recordEvents(
    touches: ThreadTouches,
    events: readonly EventRow[],
  ): void {
    for (const event of events) {
      if (event.type !== "item/started" && event.type !== "item/completed") {
        continue;
      }
      const item = event.data.item;
      touches.threadStartMs =
        touches.threadStartMs === null
          ? event.createdAt
          : Math.min(touches.threadStartMs, event.createdAt);
      if (item.type === "commandExecution") touches.discoveryPending = true;
      for (const touched of itemTouches(item)) {
        const relative = relativeInWorkspace(
          touches.rootPath,
          touched.path,
          touched.cwd,
        );
        if (relative === null || basename(relative) !== REQUIREMENTS_FILENAME) {
          continue;
        }
        const existing = touches.files.get(relative);
        if (existing !== undefined) {
          if (existing.touchedAtMs > event.createdAt) continue;
          if (
            existing.touchedAtMs === event.createdAt &&
            TOUCH_RANK[existing.touch] >= TOUCH_RANK[touched.touch]
          ) {
            continue;
          }
        }
        touches.files.set(relative, {
          path: relative,
          touch: touched.touch,
          touchedAtMs: event.createdAt,
          sha256: existing?.sha256 ?? null,
        });
      }
    }
    pruneTouches(touches);
  }

  async function scanBackwards(
    threadId: string,
    touches: ThreadTouches,
  ): Promise<void> {
    let beforeSeq: string | undefined;
    for (let page = 0; page < INITIAL_SCAN_PAGE_LIMIT; page += 1) {
      const events = await bb.sdk.threads.events.list({
        threadId,
        order: "desc",
        limit: EVENT_PAGE_SIZE,
        types: ITEM_EVENT_TYPES,
        ...(beforeSeq === undefined ? {} : { beforeSeq }),
      });
      if (events.length === 0) return;
      recordEvents(touches, events);
      const newest = events[0];
      if (newest !== undefined && touches.newestSeq === null) {
        touches.newestSeq = newest.seq;
      }
      if (events.length < Number(EVENT_PAGE_SIZE)) return;
      const oldest = events.at(-1);
      if (oldest === undefined) return;
      beforeSeq = String(oldest.seq);
    }
  }

  async function scanForwards(
    threadId: string,
    touches: ThreadTouches,
  ): Promise<void> {
    if (touches.newestSeq === null) return;
    let afterSeq = String(touches.newestSeq);
    for (let page = 0; page < INCREMENTAL_SCAN_PAGE_LIMIT; page += 1) {
      const events = await bb.sdk.threads.events.list({
        threadId,
        order: "asc",
        limit: EVENT_PAGE_SIZE,
        types: ITEM_EVENT_TYPES,
        afterSeq,
      });
      if (events.length === 0) return;
      recordEvents(touches, events);
      const newest = events.at(-1);
      if (newest === undefined) return;
      touches.newestSeq = newest.seq;
      afterSeq = String(newest.seq);
      if (events.length < Number(EVENT_PAGE_SIZE)) return;
    }
  }

  async function scanThread(
    threadId: string,
    rootPath: string,
  ): Promise<ThreadTouches> {
    const cached = threads.get(threadId);
    const touches: ThreadTouches =
      cached !== undefined && cached.rootPath === rootPath
        ? cached
        : {
            rootPath,
            files: new Map(),
            discovered: new Map(),
            newestSeq: null,
            threadStartMs: null,
            discoveryPending: false,
            lastDiscoveryAtMs: 0,
          };
    if (touches.newestSeq === null) {
      await scanBackwards(threadId, touches);
    } else {
      await scanForwards(threadId, touches);
    }
    threads.set(threadId, touches);
    return touches;
  }

  async function resolveWorkspace(
    environmentId: string,
  ): Promise<Workspace | null> {
    const environment = await bb.sdk.environments.get({ environmentId });
    if (!environment.path) return null;
    return {
      rootPath: environment.path,
      ...(environment.hostId ? { hostId: environment.hostId } : {}),
    };
  }

  async function readTextFile(
    workspace: Workspace,
    absolutePath: string,
  ): Promise<FileText | null> {
    try {
      const file = await bb.sdk.files.read({
        path: absolutePath,
        rootPath: workspace.rootPath,
        ...(workspace.hostId === undefined ? {} : { hostId: workspace.hostId }),
      });
      if (file.contentEncoding !== "utf8") return null;
      if (file.sizeBytes > FILE_BYTE_LIMIT) return null;
      return {
        content: file.content,
        sha256: file.sha256,
        modifiedAtMs: file.modifiedAtMs ?? null,
      };
    } catch (error) {
      bb.log.debug(`Could not read ${absolutePath}: ${errorMessage(error)}`);
      return null;
    }
  }

  function absolutePathFor(
    workspace: Workspace,
    relativePath: string,
  ): string | null {
    const relative = normalizedRelativePath(relativePath);
    if (relative === null) return null;
    return joinHostPath({
      rootPath: workspace.rootPath,
      relativePath: relative,
    });
  }

  async function discoverRequirements(workspace: Workspace): Promise<string[]> {
    try {
      const listing = await bb.sdk.files.listPaths({
        path: workspace.rootPath,
        includeFiles: true,
        includeDirectories: false,
        includeHidden: true,
        limit: DISCOVERY_LIMIT,
        query: REQUIREMENTS_FILENAME,
        ...(workspace.hostId === undefined ? {} : { hostId: workspace.hostId }),
      });
      const paths: string[] = [];
      for (const entry of listing.paths) {
        if (entry.kind !== "file") continue;
        if (basename(entry.path) !== REQUIREMENTS_FILENAME) continue;
        const relative = normalizedRelativePath(entry.path);
        if (relative === null) continue;
        paths.push(relative);
      }
      return paths;
    } catch (error) {
      bb.log.debug(
        `Could not list requirements files under ${workspace.rootPath}: ${errorMessage(error)}`,
      );
      return [];
    }
  }

  function pruneDiscovered(touches: ThreadTouches): void {
    if (touches.discovered.size <= DISCOVERY_BASELINE_LIMIT) return;
    for (const path of touches.discovered.keys()) {
      if (touches.discovered.size <= DISCOVERY_BASELINE_LIMIT) return;
      touches.discovered.delete(path);
    }
  }

  function changedAfterThreadStart(
    touches: ThreadTouches,
    modifiedAtMs: number | null,
  ): boolean {
    if (modifiedAtMs === null || touches.threadStartMs === null) return false;
    return modifiedAtMs > touches.threadStartMs;
  }

  async function adoptDiscoveredFiles(
    workspace: Workspace,
    touches: ThreadTouches,
    now: number,
    probes: Map<string, FileText>,
  ): Promise<void> {
    const fresh = (await discoverRequirements(workspace)).filter(
      (path) => !touches.files.has(path) && !probes.has(path),
    );
    await forEachConcurrent(
      fresh,
      DISCOVERY_PROBE_CONCURRENCY,
      async (path) => {
        const absolutePath = absolutePathFor(workspace, path);
        if (absolutePath === null) return;
        const file = await readTextFile(workspace, absolutePath);
        if (file !== null) probes.set(path, file);
      },
    );
    for (const path of fresh) {
      const file = probes.get(path);
      if (file === undefined) continue;
      const baseline = touches.discovered.get(path);
      const changed =
        baseline === undefined
          ? changedAfterThreadStart(touches, file.modifiedAtMs)
          : baseline.sha256 !== file.sha256;
      if (baseline === undefined || changed) {
        touches.discovered.delete(path);
        touches.discovered.set(path, {
          sha256: file.sha256,
          modifiedAtMs: file.modifiedAtMs,
        });
      }
      if (!changed) continue;
      touches.files.set(path, {
        path,
        touch: "touched",
        touchedAtMs: now,
        sha256: file.sha256,
      });
    }
    pruneDiscovered(touches);
  }

  async function reconcileWorkspace(
    workspace: Workspace,
    touches: ThreadTouches,
    now: number,
  ): Promise<Map<string, FileText>> {
    const contents = new Map<string, FileText>();
    const probes = new Map<string, FileText>();
    if (
      touches.discoveryPending &&
      now - touches.lastDiscoveryAtMs >= DISCOVERY_COOLDOWN_MS
    ) {
      touches.lastDiscoveryAtMs = now;
      touches.discoveryPending = false;
      await adoptDiscoveredFiles(workspace, touches, now, probes);
      pruneTouches(touches);
    }
    const candidates = [...touches.files.values()]
      .sort((left, right) => right.touchedAtMs - left.touchedAtMs)
      .slice(0, READ_FILE_LIMIT);
    for (const entry of candidates) {
      let file = probes.get(entry.path);
      if (file === undefined) {
        const absolutePath = absolutePathFor(workspace, entry.path);
        if (absolutePath === null) continue;
        const read = await readTextFile(workspace, absolutePath);
        if (read === null) continue;
        file = read;
      }
      contents.set(entry.path, file);
      if (entry.sha256 === null) {
        entry.sha256 = file.sha256;
        continue;
      }
      if (entry.sha256 === file.sha256) continue;
      entry.sha256 = file.sha256;
      entry.touch = "edited";
      entry.touchedAtMs = now;
    }
    return contents;
  }

  async function listRequirements(
    threadId: string,
    environmentId: string,
  ): Promise<RequirementsFile[]> {
    const workspace = await resolveWorkspace(environmentId).catch(() => null);
    if (workspace === null) return [];
    const touches = await scanThread(threadId, workspace.rootPath);
    const contents = await reconcileWorkspace(workspace, touches, Date.now());
    const recent = [...touches.files.values()]
      .sort((left, right) => right.touchedAtMs - left.touchedAtMs)
      .slice(0, LISTED_FILE_LIMIT);
    const files: RequirementsFile[] = [];
    for (const touched of recent) {
      let file = contents.get(touched.path);
      if (file === undefined) {
        const absolutePath = absolutePathFor(workspace, touched.path);
        if (absolutePath === null) continue;
        const read = await readTextFile(workspace, absolutePath);
        if (read === null) continue;
        file = read;
      }
      files.push({
        path: touched.path,
        content: file.content,
        sha256: file.sha256,
        touchedAtMs: touched.touchedAtMs,
        touch: touched.touch,
      });
    }
    return files;
  }

  async function saveRequirements(args: {
    threadId: string;
    environmentId: string;
    path: string;
    content: string;
    expectedSha256: string | null;
  }): Promise<SaveOutcome> {
    const workspace = await resolveWorkspace(args.environmentId);
    if (workspace === null) {
      throw new Error("This thread has no workspace to save into");
    }
    const absolutePath = absolutePathFor(workspace, args.path);
    if (absolutePath === null) {
      throw new Error("This file is outside the thread's workspace");
    }
    if (basename(absolutePath) !== REQUIREMENTS_FILENAME) {
      throw new Error("Only requirements.md files are edited here");
    }
    const result = await bb.sdk.files.write({
      path: absolutePath,
      rootPath: workspace.rootPath,
      content: args.content,
      contentEncoding: "utf8",
      expectedSha256: args.expectedSha256,
      ...(workspace.hostId === undefined ? {} : { hostId: workspace.hostId }),
    });
    if (result.outcome === "written") {
      const relative = normalizedRelativePath(args.path);
      const entry =
        relative === null
          ? undefined
          : threads.get(args.threadId)?.files.get(relative);
      if (entry !== undefined) entry.sha256 = result.sha256;
      return { outcome: "saved", sha256: result.sha256 };
    }
    const current = await readTextFile(workspace, absolutePath);
    return {
      outcome: "conflict",
      currentSha256: result.currentSha256,
      content: current?.content ?? null,
    };
  }

  async function threadEnvironmentId(threadId: string): Promise<string> {
    const thread = await bb.sdk.threads.get({ threadId });
    const environmentId = thread.environmentId ?? null;
    if (environmentId === null) {
      throw new PluginCliError("That thread has no workspace", {
        code: "thread_without_workspace",
        hint: "Open the thread in bb and give it an environment first.",
      });
    }
    return environmentId;
  }

  bb.rpc.register(requirementsInlineRpcContract, {
    async list({ threadId, environmentId }) {
      return { files: await listRequirements(threadId, environmentId) };
    },

    async save({ threadId, environmentId, path, content, expectedSha256 }) {
      return saveRequirements({
        threadId,
        environmentId,
        path,
        content,
        expectedSha256,
      });
    },
  });

  bb.cli.register(
    defineCli({
      name: "requirements",
      summary:
        "Read and edit the requirements.md files a thread's agent touched",
      description:
        "Lists the plan requirements a thread's agent read, edited, or touched through a command, and writes them back with the same version check bb's thread header uses.",
      commands: {
        list: cliCommand({
          summary: "List those requirements.md files",
          options: {
            thread: {
              type: "string",
              required: true,
              description: "Thread id",
            },
            json: JSON_OPTION,
          },
          async run({ options }) {
            const environmentId = await threadEnvironmentId(options.thread);
            const files = await listRequirements(options.thread, environmentId);
            return {
              exitCode: 0,
              stdout: options.json
                ? JSON.stringify({ files })
                : files.length === 0
                  ? "No requirements.md files in this thread"
                  : files
                      .map((file) => `${file.path}\t${file.touch}`)
                      .join("\n"),
            };
          },
        }),
        save: cliCommand({
          summary: "Write one of those files",
          options: {
            thread: {
              type: "string",
              required: true,
              description: "Thread id",
            },
            path: {
              type: "string",
              required: true,
              description: "Path the list command printed",
            },
            content: {
              type: "string",
              required: true,
              stdin: true,
              description:
                "The file's new content, or pipe it with --content-stdin",
            },
            expect: {
              type: "string",
              description:
                "SHA-256 the file must still have, or 'none' to overwrite whatever is on disk",
            },
            json: JSON_OPTION,
          },
          async run({ options }) {
            const environmentId = await threadEnvironmentId(options.thread);
            const expectedSha256 =
              options.expect === undefined || options.expect === "none"
                ? null
                : options.expect;
            const result = await saveRequirements({
              threadId: options.thread,
              environmentId,
              path: options.path,
              content: options.content,
              expectedSha256,
            });
            if (result.outcome === "saved") {
              return {
                exitCode: 0,
                stdout: options.json
                  ? JSON.stringify(result)
                  : `Saved ${options.path} (${result.sha256})`,
              };
            }
            return {
              exitCode: 1,
              stdout: options.json
                ? JSON.stringify(result)
                : `Conflict: ${options.path} is now ${result.currentSha256 ?? "unreadable"}; read it again, then rerun with --expect <sha256> or --expect none`,
            };
          },
        }),
      },
    }),
  );

  bb.events.on("experimental_thread.events", ({ thread }) => {
    if (!threads.has(thread.id)) return;
    bb.realtime.publish(REALTIME_CHANNEL, { threadId: thread.id });
  });

  bb.events.on("thread.deleted", ({ thread }) => {
    threads.delete(thread.id);
  });
}
