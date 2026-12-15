import type { HostDaemonWorkspaceEnvironment } from "@bb/host-daemon-contract";
import { execPortableFile } from "@bb/process-utils";

const DIRENV_ALLOW_TIMEOUT_MS = 10_000;
const DIRENV_EXPORT_TIMEOUT_MS = 30_000;
const DIRENV_OUTPUT_MAX_BYTES = 1024 * 1024;
const DIRENV_BOOKKEEPING_PREFIX = "DIRENV_";
const ANSI_ESCAPE = /\u001b\[[0-9;]*m/gu;
const DIRENV_LOG_PREFIX = "direnv:";

export interface WorkspaceEnvironmentCommandResult {
  code: number | string | null;
  stderr: string;
  stdout: string;
}

export interface WorkspaceEnvironmentCommandArgs {
  args: string[];
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}

export type WorkspaceEnvironmentRunner = (
  args: WorkspaceEnvironmentCommandArgs,
) => Promise<WorkspaceEnvironmentCommandResult>;

export interface ResolvedWorkspaceEnvironment {
  env: Record<string, string>;
  warning: string | null;
}

export interface ResolveWorkspaceEnvironmentArgs {
  environment: HostDaemonWorkspaceEnvironment;
  env: NodeJS.ProcessEnv;
  path: string;
}

export type ResolveWorkspaceEnvironment = (
  args: ResolveWorkspaceEnvironmentArgs,
) => Promise<ResolvedWorkspaceEnvironment>;

const NOTHING: ResolvedWorkspaceEnvironment = { env: {}, warning: null };

function stringField(error: unknown, field: "stderr" | "stdout"): string {
  if (typeof error !== "object" || error === null || !(field in error)) {
    return "";
  }
  const value = (error as Record<string, unknown>)[field];
  return typeof value === "string" ? value : "";
}

function exitCode(error: unknown): number | string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return null;
  }
  const value = (error as Record<string, unknown>).code;
  return typeof value === "number" || typeof value === "string" ? value : null;
}

/**
 * direnv itself, run through the host toolchain so the executable comes from
 * the user's login-shell PATH. A non-zero exit is data here, not a failure:
 * `direnv export` reports a blocked `.envrc` that way.
 */
export const runWorkspaceEnvironmentCommand: WorkspaceEnvironmentRunner = async (
  args,
) => {
  try {
    const result = await execPortableFile(args.command, args.args, {
      cwd: args.cwd,
      env: args.env,
      maxBuffer: DIRENV_OUTPUT_MAX_BYTES,
      timeout: args.timeoutMs,
    });
    return { code: 0, stderr: result.stderr, stdout: result.stdout };
  } catch (error) {
    return {
      code: exitCode(error),
      stderr: stringField(error, "stderr"),
      stdout: stringField(error, "stdout"),
    };
  }
};

function missingCommand(code: number | string | null): boolean {
  return code === "ENOENT" || code === 127;
}

function warningText(stderr: string): string | null {
  for (const raw of stderr.split("\n")) {
    const line = raw.replace(ANSI_ESCAPE, "").trim();
    if (!line.startsWith(DIRENV_LOG_PREFIX)) continue;
    const text = line.slice(DIRENV_LOG_PREFIX.length).trim();
    if (text.length > 0) return text;
  }
  return null;
}

export function parseDirenvExport(
  stdout: string,
): Record<string, string> | null {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value !== "string") return null;
    if (name.startsWith(DIRENV_BOOKKEEPING_PREFIX)) continue;
    if (name.length === 0) continue;
    env[name] = value;
  }
  return env;
}

function failureWarning(path: string, stderr: string): string {
  const reason = warningText(stderr);
  if (reason === null) {
    return `direnv could not export the environment for ${path}, so bb started without the workspace environment from ${path}/.envrc.`;
  }
  if (/is blocked/u.test(reason)) {
    return `direnv: ${reason}. bb started without the workspace environment from ${path}/.envrc. Run \`direnv allow\` there to approve it.`;
  }
  return `direnv: ${reason}. bb started without the workspace environment from ${path}/.envrc.`;
}

// direnv looks for `.envrc` approval records under the user's config and data
// directories, so a launch that hands it only a PATH cannot resolve anything.
const DIRENV_HOME_NAMES = [
  "HOME",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
] as const;

function direnvEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const resolved: NodeJS.ProcessEnv = { ...env };
  for (const name of DIRENV_HOME_NAMES) {
    if (resolved[name] === undefined && process.env[name] !== undefined) {
      resolved[name] = process.env[name];
    }
  }
  resolved.DIRENV_LOG_FORMAT = "";
  return resolved;
}

/**
 * The workspace environment a shell would get from an `.envrc`: resolved once
 * per launch, from the same base environment the launch itself starts in, so
 * the exported entries are exactly the delta `.envrc` adds.
 */
export function createWorkspaceEnvironmentResolver(
  run: WorkspaceEnvironmentRunner = runWorkspaceEnvironmentCommand,
): ResolveWorkspaceEnvironment {
  return async (args) => {
    if (args.environment.mode !== "direnv") return NOTHING;
    const env = direnvEnvironment(args.env);
    const exportDirenv = () =>
      run({
        args: ["export", "json"],
        command: "direnv",
        cwd: args.path,
        env,
        timeoutMs: DIRENV_EXPORT_TIMEOUT_MS,
      });
    let exported = await exportDirenv();
    if (missingCommand(exported.code)) return NOTHING;
    if (exported.code !== 0 && args.environment.allow) {
      await run({
        args: ["allow", args.path],
        command: "direnv",
        cwd: args.path,
        env,
        timeoutMs: DIRENV_ALLOW_TIMEOUT_MS,
      });
      exported = await exportDirenv();
      if (missingCommand(exported.code)) return NOTHING;
    }
    if (exported.code !== 0) {
      return { env: {}, warning: failureWarning(args.path, exported.stderr) };
    }
    const parsed = parseDirenvExport(exported.stdout);
    if (parsed === null) {
      return {
        env: {},
        warning: `direnv returned an environment bb could not read for ${args.path}, so bb started without it.`,
      };
    }
    return { env: parsed, warning: null };
  };
}
