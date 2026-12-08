import { join } from "node:path";
import {
  COMMAND_UNRUNNABLE,
  type CommandResult,
  type FilingHostDeps,
  runIn,
  workspacePresence,
} from "../../filing/host/entry.js";
import {
  type GitCommit,
  type LandedSince,
  type LandedSinceInput,
  sweepHostContract,
  type WorkspaceState,
  type WorkspaceStateInput,
} from "../host-contract.js";

const FIELD = "\u001f";
const RECORD = "\u001e";
const MAX_DIFF_CHARS = 4_000;
const MAX_COMMITS = 40;
const COMMIT_FORMAT = `--format=%H${FIELD}%aI${FIELD}%s${RECORD}`;

function firstLine(text: string): string {
  return (
    text
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line !== "") ?? ""
  );
}

function tailOf(result: CommandResult): string {
  const text = result.stderr.trim() || result.stdout.trim();
  const line = text.split("\n").at(-1) ?? `exit ${String(result.code)}`;
  return line.slice(0, 400);
}

function nonEmptyLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/\r$/u, "").trim())
    .filter((line) => line !== "");
}

export function parseCommitLog(stdout: string): GitCommit[] {
  const commits: GitCommit[] = [];
  let current: GitCommit | null = null;

  for (const raw of stdout.split("\n")) {
    const line = raw.replace(/\r$/u, "");
    if (line.trim() === "") continue;
    if (line.includes(FIELD)) {
      const fields = line.replace(/\u001e$/u, "").split(FIELD);
      const [sha = "", at = "", subject = ""] = fields;
      if (sha === "" || Number.isNaN(Date.parse(at))) {
        current = null;
        continue;
      }
      current = {
        sha,
        at,
        subject: subject.trim() === "" ? sha.slice(0, 7) : subject.trim(),
        body: "",
        paths: [],
      };
      commits.push(current);
      continue;
    }
    current?.paths.push(line.trim());
  }

  return commits;
}

async function currentBranch(
  deps: FilingHostDeps,
  root: string,
): Promise<string | null> {
  const result = await runIn(deps, root, [
    "git",
    "rev-parse",
    "--abbrev-ref",
    "HEAD",
  ]);
  if (result.code !== 0) return null;
  const branch = firstLine(result.stdout);
  return branch === "" || branch === "HEAD" ? null : branch;
}

async function defaultBranch(
  deps: FilingHostDeps,
  root: string,
): Promise<string | null> {
  const result = await runIn(deps, root, [
    "git",
    "symbolic-ref",
    "--short",
    "refs/remotes/origin/HEAD",
  ]);
  if (result.code !== 0) return null;
  const ref = firstLine(result.stdout);
  if (ref === "") return null;
  return ref.startsWith("origin/") ? ref.slice("origin/".length) : ref;
}

async function mainRef(
  deps: FilingHostDeps,
  root: string,
): Promise<string | null> {
  for (const ref of ["refs/remotes/origin/main", "refs/heads/main"]) {
    const result = await runIn(deps, root, ["git", "rev-parse", "--verify", ref]);
    if (result.code === 0) {
      return ref.startsWith("refs/remotes/origin/")
        ? ref.slice("refs/remotes/".length)
        : ref.slice("refs/heads/".length);
    }
  }
  return null;
}

function emptyState(path: string): WorkspaceState {
  return {
    path,
    root: null,
    branch: null,
    defaultBranch: null,
    uncommitted: [],
    uncommittedDiff: "",
    unpushed: [],
    problem: null,
  };
}

function safeProbe(path: string): string | null {
  if (path === "" || path.startsWith("/") || path.startsWith("~")) return null;
  if (path.split("/").includes("..")) return null;
  return path;
}

export function sweepHostHandlers(deps: FilingHostDeps) {
  return {
    async workspaceState(
      input: WorkspaceStateInput,
    ): Promise<WorkspaceState> {
      const empty = emptyState(input.path);
      const presence = await workspacePresence(deps, input.path);
      if (presence.reason !== null) {
        return { ...empty, problem: presence.reason };
      }
      const top = await runIn(deps, input.path, [
        "git",
        "rev-parse",
        "--show-toplevel",
      ]);
      if (top.code === COMMAND_UNRUNNABLE) {
        return { ...empty, problem: tailOf(top) };
      }
      if (top.code !== 0) return empty;
      const root = firstLine(top.stdout);
      if (root === "") {
        return { ...empty, problem: "git could not name the repository root" };
      }

      const branch = await currentBranch(deps, root);
      const base = await defaultBranch(deps, root);

      const status = await runIn(deps, root, ["git", "status", "--porcelain"]);
      if (status.code !== 0) {
        return {
          ...empty,
          root,
          branch,
          defaultBranch: base,
          problem: `git could not read the checkout's status: ${tailOf(status)}`,
        };
      }
      const uncommitted = nonEmptyLines(status.stdout);

      const head = await runIn(deps, root, ["git", "rev-parse", "--verify", "HEAD"]);
      const hasHead = head.code === 0;

      const diff = hasHead
        ? await runIn(deps, root, ["git", "diff", "HEAD"])
        : { code: 0, stdout: "", stderr: "" };
      const uncommittedDiff =
        diff.code === 0 ? diff.stdout.slice(0, MAX_DIFF_CHARS) : "";

      const log = hasHead
        ? await runIn(deps, root, [
            "git",
            "log",
            `--max-count=${String(MAX_COMMITS)}`,
            COMMIT_FORMAT,
            "HEAD",
            "--not",
            "--remotes",
          ])
        : { code: 0, stdout: "", stderr: "" };
      const unpushed =
        log.code === 0
          ? parseCommitLog(log.stdout)
          : [];
      const problem =
        diff.code !== 0 || log.code !== 0
          ? `git could not read the checkout's work: ${tailOf(log.code !== 0 ? log : diff)}`
          : null;

      return {
        path: input.path,
        root,
        branch,
        defaultBranch: base,
        uncommitted,
        uncommittedDiff,
        unpushed,
        problem,
      };
    },

    async landedSince(input: LandedSinceInput): Promise<LandedSince> {
      const presence = await workspacePresence(deps, input.path);
      if (presence.reason !== null) {
        return { commits: [], paths: [], problem: presence.reason };
      }
      const top = await runIn(deps, input.path, [
        "git",
        "rev-parse",
        "--show-toplevel",
      ]);
      if (top.code === COMMAND_UNRUNNABLE) {
        return { commits: [], paths: [], problem: tailOf(top) };
      }
      if (top.code !== 0) {
        return { commits: [], paths: [], problem: null };
      }
      const root = firstLine(top.stdout);
      if (root === "") {
        return {
          commits: [],
          paths: [],
          problem: "git could not name the repository root",
        };
      }

      const ref = await mainRef(deps, root);
      if (ref === null) {
        return {
          commits: [],
          paths: [],
          problem: "the checkout has no main branch to read what landed",
        };
      }

      const log = await runIn(deps, root, [
        "git",
        "log",
        ref,
        `--since=${input.since}`,
        `--max-count=${String(MAX_COMMITS)}`,
        COMMIT_FORMAT,
        "--name-only",
      ]);
      const probes = await Promise.all(
        input.probePaths.map(async (probe) => {
          const safe = safeProbe(probe);
          if (safe === null) return { path: probe, exists: false };
          return { path: probe, exists: await deps.fs.exists(join(root, safe)) };
        }),
      );

      return {
        commits: log.code === 0 ? parseCommitLog(log.stdout) : [],
        paths: probes,
        problem:
          log.code === 0
            ? null
            : `git could not read what landed on main: ${tailOf(log)}`,
      };
    },
  };
}
