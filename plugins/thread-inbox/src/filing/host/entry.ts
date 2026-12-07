import { join } from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import {
  type CreateIssueInput,
  type CreatePlanTaskInput,
  type CreateStoreTaskInput,
  filingHostContract,
  type FilingRepoInspection,
  type InspectInput,
  type InspectOutput,
  type StoreInspection,
} from "../host-contract.js";
import {
  type FilingFs,
  inspectSubstrate,
  type SubstrateCheckout,
  substrateScriptPath,
} from "./plan-files.js";
import {
  forgeOf,
  parseRemoteUrl,
  remoteProblem,
  safeHost,
  safeRepoPath,
} from "./remote.js";

export interface CommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CommandOptions {
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
}

export type CommandRunner = (
  argv: readonly string[],
  options: CommandOptions,
) => Promise<CommandResult>;

export interface FilingHostDeps {
  readonly fs: FilingFs;
  readonly run: CommandRunner;
  readonly env: (name: string) => string | undefined;
  readonly homedir: () => string;
  readonly fetch: typeof fetch;
}

const MAX_DETAIL_CHARS = 400;

function tail(result: CommandResult): string {
  const text = result.stderr.trim() || result.stdout.trim();
  const line = text.split("\n").at(-1) ?? `exit ${String(result.code)}`;
  return line.slice(0, MAX_DETAIL_CHARS);
}

function firstLine(text: string): string {
  return (
    text
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line !== "") ?? ""
  );
}

function firstUrl(text: string): string {
  return (
    text
      .split("\n")
      .map((line) => line.trim())
      .find((line) => /^https?:\/\//u.test(line)) ?? ""
  );
}

export async function inspectRepo(
  deps: FilingHostDeps,
  path: string,
): Promise<FilingRepoInspection | null> {
  const top = await deps.run(["git", "rev-parse", "--show-toplevel"], {
    cwd: path,
  });
  if (top.code !== 0) return null;
  const root = firstLine(top.stdout);
  if (root === "") return null;
  const remote = await deps.run(["git", "remote", "get-url", "origin"], {
    cwd: root,
  });
  const url = remote.code === 0 ? firstLine(remote.stdout) : "";
  const parsed = url === "" ? null : parseRemoteUrl(url);
  if (parsed === null) {
    return {
      root,
      forge: null,
      host: null,
      repo: null,
      problem: url === "" ? null : `the repository's origin remote is not a forge URL (${url})`,
    };
  }
  const problem = remoteProblem(parsed);
  if (problem !== null) {
    return { root, forge: null, host: null, repo: null, problem };
  }
  return {
    root,
    forge: forgeOf(parsed.host),
    host: parsed.host,
    repo: parsed.repo,
    problem: null,
  };
}

export async function inspectStore(
  deps: FilingHostDeps,
  start: string,
  substrateDir: string | null,
  substrate: SubstrateCheckout | null,
): Promise<StoreInspection> {
  const disabled = deps.env("WORKFLOW_SUBSTRATE_DISABLED");
  if (disabled !== undefined && disabled !== "") {
    return {
      state: "unreachable",
      reason: "the workflow substrate is disabled on this machine",
    };
  }
  if (substrate === null) {
    return {
      state: "unknown",
      reason: `no workflow-substrate checkout was found from ${substrateDir ?? start}; set the Workflow-substrate checkout setting`,
    };
  }
  const check = await deps
    .run(["sh", substrateScriptPath(substrate.root), "--check"], {
      cwd: substrate.root,
    })
    .catch((error: unknown) => ({
      code: 1,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
    }));
  const output = `${check.stdout}\n${check.stderr}`;
  if (output.includes("store ok")) {
    return { state: "reachable", reason: null };
  }
  const unreachable = /store UNREACHABLE[^\n]*/u.exec(output);
  if (unreachable !== null) {
    return {
      state: "unreachable",
      reason: unreachable[0].replace(/^substrate-dsn:\s*/u, "").trim(),
    };
  }
  return {
    state: "unknown",
    reason:
      firstLine(check.stderr) ||
      firstLine(check.stdout) ||
      `the reachability check exited ${String(check.code)}`,
  };
}

export async function createPlanTask(
  deps: FilingHostDeps,
  input: CreatePlanTaskInput,
): Promise<{ taskId: string }> {
  const result = await deps.run(
    ["ws", "new", input.plan, input.node, input.title, "--no-start"],
    { cwd: input.root, env: { SUBSTRATE_ACTOR: input.actor } },
  );
  if (result.code !== 0) {
    throw new Error(`ws new refused to file it: ${tail(result)}`);
  }
  const taskId = firstLine(result.stdout);
  if (taskId === "") {
    throw new Error(
      `ws new printed no task id: ${result.stdout.trim().slice(0, MAX_DETAIL_CHARS)}`,
    );
  }
  return { taskId };
}

export async function createStoreTask(
  deps: FilingHostDeps,
  input: CreateStoreTaskInput,
): Promise<{ taskId: string }> {
  const result = await deps.run(
    [
      "sh",
      substrateScriptPath(input.root),
      "--role",
      "workstation",
      "--",
      "decide",
      "--kind",
      "created",
      "--title",
      input.title,
      "--actor",
      input.actor,
    ],
    { cwd: input.root },
  );
  if (result.code !== 0) {
    throw new Error(`the workflow store refused the task: ${tail(result)}`);
  }
  const parsed: unknown = (() => {
    try {
      return JSON.parse(result.stdout) as unknown;
    } catch {
      return null;
    }
  })();
  const subject =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { subject?: unknown }).subject
      : undefined;
  if (typeof subject !== "string" || subject === "") {
    throw new Error(
      `the workflow store returned no task id: ${result.stdout.trim().slice(0, MAX_DETAIL_CHARS)}`,
    );
  }
  return { taskId: subject };
}

export async function forgejoToken(
  deps: FilingHostDeps,
  host: string,
): Promise<string> {
  const file = join(deps.homedir(), ".git-credentials");
  const text = await deps.fs.readFile(file).catch(() => {
    throw new Error(
      `cannot read ${file} — opening a Forgejo issue needs the token git stores there`,
    );
  });
  const escaped = host.replace(/\./gu, "\\.");
  const line = new RegExp(`^https://[^:/]+:[^@]+@${escaped}`, "u");
  for (const entry of text.split("\n")) {
    const trimmed = entry.trim();
    if (!line.test(trimmed)) continue;
    const token = /^https:\/\/[^:/]+:([^@]+)@/u.exec(trimmed);
    if (token?.[1] !== undefined) return decodeURIComponent(token[1]);
  }
  throw new Error(
    `no stored credential for ${host} in ${file} — push once with git to store it`,
  );
}

function refuseUnsafeTarget(input: CreateIssueInput): {
  host: string;
  repo: string;
} {
  const host = safeHost(input.host);
  if (host === null) {
    throw new Error(
      `refusing to file an issue on an unusable forge host (${input.host})`,
    );
  }
  const repo = safeRepoPath(input.repo);
  if (repo === null) {
    throw new Error(
      `refusing to file an issue on an unusable repository path (${input.repo}); filing needs exactly owner/repo`,
    );
  }
  return { host, repo };
}

export async function createForgejoIssue(
  deps: FilingHostDeps,
  input: CreateIssueInput,
): Promise<{ url: string }> {
  const target = refuseUnsafeTarget(input);
  const token = await forgejoToken(deps, target.host);
  const response = await deps
    .fetch(`https://${target.host}/api/v1/repos/${target.repo}/issues`, {
      method: "POST",
      headers: {
        authorization: `token ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: input.title, body: input.body }),
    })
    .catch((error: unknown) => {
      throw new Error(
        `Forgejo API unreachable (${target.host}): ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(
      `Forgejo refused the issue (HTTP ${String(response.status)}): ${text.slice(0, MAX_DETAIL_CHARS)}`,
    );
  }
  const parsed: unknown = (() => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  })();
  const url =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { html_url?: unknown }).html_url
      : undefined;
  if (typeof url !== "string" || url === "") {
    throw new Error(
      `Forgejo returned no issue URL: ${text.slice(0, MAX_DETAIL_CHARS)}`,
    );
  }
  return { url };
}

export async function createGithubIssue(
  deps: FilingHostDeps,
  input: CreateIssueInput,
): Promise<{ url: string }> {
  const target = refuseUnsafeTarget(input);
  const result = await deps.run(
    [
      "gh",
      "issue",
      "create",
      "--repo",
      target.repo,
      "--title",
      input.title,
      "--body",
      input.body,
    ],
    { cwd: input.path },
  );
  if (result.code !== 0) {
    throw new Error(`GitHub refused the issue: ${tail(result)}`);
  }
  const url = firstUrl(result.stdout);
  if (url === "") {
    throw new Error(
      `gh printed no issue URL: ${result.stdout.trim().slice(0, MAX_DETAIL_CHARS)}`,
    );
  }
  return { url };
}

export function filingHostHandlers(deps: FilingHostDeps) {
  return {
    async inspect(input: InspectInput): Promise<InspectOutput> {
      const [repo, substrate] = await Promise.all([
        inspectRepo(deps, input.path),
        inspectSubstrate(deps.fs, input.substrateDir ?? input.path),
      ]);
      return {
        repo,
        substrate:
          substrate === null
            ? null
            : {
                root: substrate.root,
                plans: substrate.plans.map((plan) => ({
                  slug: plan.slug,
                  nodes: [...plan.nodes],
                })),
              },
        store: await inspectStore(
          deps,
          input.path,
          input.substrateDir,
          substrate,
        ),
      };
    },
    createPlanTask: (input: CreatePlanTaskInput) =>
      createPlanTask(deps, input),
    createStoreTask: (input: CreateStoreTaskInput) =>
      createStoreTask(deps, input),
    createIssue: (input: CreateIssueInput) =>
      input.forge === "github"
        ? createGithubIssue(deps, input)
        : createForgejoIssue(deps, input),
  };
}

export function filingHostEntry(deps: FilingHostDeps) {
  return experimental_defineHostEntry({
    contract: filingHostContract,
    handlers: filingHostHandlers(deps),
  });
}
