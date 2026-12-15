import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createWorkspaceEnvironmentResolver,
  parseDirenvExport,
  runWorkspaceEnvironmentCommand,
} from "./workspace-environment.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

async function scratchWorkspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bb-workspace-env-"));
  roots.push(root);
  return root;
}

async function fakeDirenv(
  workspace: string,
  script: string,
): Promise<{ env: NodeJS.ProcessEnv; workspace: string }> {
  const bin = join(workspace, ".fake-bin");
  await mkdir(bin, { recursive: true });
  const file = join(bin, "direnv");
  await writeFile(file, `#!/bin/sh\n${script}\n`);
  await chmod(file, 0o755);
  return {
    env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
    workspace,
  };
}

describe("parseDirenvExport", () => {
  it("keeps exported values and drops direnv's own bookkeeping", () => {
    const parsed = parseDirenvExport(
      JSON.stringify({
        DIRENV_DIFF: "eJx-base64",
        DIRENV_DIR: "-/tmp/ws",
        DIRENV_FILE: "/tmp/ws/.envrc",
        DIRENV_WATCHES: "eJx-base64",
        FOO: "bar",
        PATH: "/dev-shell/bin:/usr/bin",
      }),
    );

    expect(parsed).toEqual({ FOO: "bar", PATH: "/dev-shell/bin:/usr/bin" });
  });

  it("reads an empty export as no variables", () => {
    expect(parseDirenvExport("")).toEqual({});
    expect(parseDirenvExport("  \n")).toEqual({});
  });

  it("rejects values bb cannot pass to a process", () => {
    expect(parseDirenvExport(JSON.stringify({ COUNT: 3 }))).toBeNull();
    expect(parseDirenvExport("[1, 2]")).toBeNull();
    expect(parseDirenvExport("not json")).toBeNull();
  });
});

describe("workspace environment resolution", () => {
  it("adds the exported environment when the workspace has an approved .envrc", async () => {
    const workspace = await scratchWorkspace();
    const fake = await fakeDirenv(
      workspace,
      `case "$1" in
  export) printf '{"DIRENV_DIFF":"x","FOO":"bar","PATH":"/dev-shell/bin:/usr/bin"}\\n' ;;
esac`,
    );
    const resolve = createWorkspaceEnvironmentResolver(
      runWorkspaceEnvironmentCommand,
    );

    const resolved = await resolve({
      environment: { allow: false, mode: "direnv" },
      env: fake.env,
      path: fake.workspace,
    });

    expect(resolved).toEqual({
      env: { FOO: "bar", PATH: "/dev-shell/bin:/usr/bin" },
      warning: null,
    });
  });

  it("allows the .envrc and retries when the project permits it", async () => {
    const workspace = await scratchWorkspace();
    const callsFile = join(workspace, "calls");
    const fake = await fakeDirenv(
      workspace,
      `printf '%s\\n' "$1" >> '${callsFile}'
case "$1" in
  export)
    if [ -f '${workspace}/.allowed' ]; then
      printf '{"FOO":"bar"}\\n'
    else
      printf 'direnv: error %s/.envrc is blocked. Run direnv allow to approve its content\\n' '${workspace}' >&2
      exit 1
    fi
    ;;
  allow) : > '${workspace}/.allowed' ;;
esac`,
    );
    const resolve = createWorkspaceEnvironmentResolver(
      runWorkspaceEnvironmentCommand,
    );

    const resolved = await resolve({
      environment: { allow: true, mode: "direnv" },
      env: fake.env,
      path: fake.workspace,
    });

    expect(resolved).toEqual({ env: { FOO: "bar" }, warning: null });
    expect((await readFile(callsFile, "utf8")).trim().split("\n")).toEqual([
      "export",
      "allow",
      "export",
    ]);
  });

  it("explains a blocked .envrc and starts without it when allowing is not permitted", async () => {
    const workspace = await scratchWorkspace();
    const fake = await fakeDirenv(
      workspace,
      `case "$1" in
  export)
    printf 'direnv: error %s/.envrc is blocked. Run direnv allow to approve its content\\n' '${workspace}' >&2
    exit 1
    ;;
esac`,
    );
    const resolve = createWorkspaceEnvironmentResolver(
      runWorkspaceEnvironmentCommand,
    );

    const resolved = await resolve({
      environment: { allow: false, mode: "direnv" },
      env: fake.env,
      path: fake.workspace,
    });

    expect(resolved.env).toEqual({});
    expect(resolved.warning).toContain("is blocked");
    expect(resolved.warning).toContain("direnv allow");
    expect(resolved.warning).toContain(workspace);
  });

  it("starts silently when direnv is not installed", async () => {
    const workspace = await scratchWorkspace();
    const resolve = createWorkspaceEnvironmentResolver(
      runWorkspaceEnvironmentCommand,
    );

    const resolved = await resolve({
      environment: { allow: true, mode: "direnv" },
      env: { PATH: join(workspace, "nowhere") },
      path: workspace,
    });

    expect(resolved).toEqual({ env: {}, warning: null });
  });

  it("leaves the environment alone for a workspace without an .envrc", async () => {
    const workspace = await scratchWorkspace();
    const fake = await fakeDirenv(workspace, "exit 0");
    const resolve = createWorkspaceEnvironmentResolver(
      runWorkspaceEnvironmentCommand,
    );

    const resolved = await resolve({
      environment: { allow: false, mode: "direnv" },
      env: fake.env,
      path: fake.workspace,
    });

    expect(resolved).toEqual({ env: {}, warning: null });
  });

  it("reports an environment it cannot read instead of passing it on", async () => {
    const workspace = await scratchWorkspace();
    const fake = await fakeDirenv(
      workspace,
      `case "$1" in
  export) printf '{"COUNT":3}\\n' ;;
esac`,
    );
    const resolve = createWorkspaceEnvironmentResolver(
      runWorkspaceEnvironmentCommand,
    );

    const resolved = await resolve({
      environment: { allow: false, mode: "direnv" },
      env: fake.env,
      path: fake.workspace,
    });

    expect(resolved.env).toEqual({});
    expect(resolved.warning).toContain("could not read");
  });

  it("reports a direnv failure that is not a blocked .envrc without the allow advice", async () => {
    const workspace = await scratchWorkspace();
    const fake = await fakeDirenv(
      workspace,
      `case "$1" in
  export)
    printf "direnv: error couldn't find a configuration directory for direnv\\n" >&2
    exit 1
    ;;
esac`,
    );
    const resolve = createWorkspaceEnvironmentResolver(
      runWorkspaceEnvironmentCommand,
    );

    const resolved = await resolve({
      environment: { allow: true, mode: "direnv" },
      env: fake.env,
      path: fake.workspace,
    });

    expect(resolved.env).toEqual({});
    expect(resolved.warning).toContain("configuration directory");
    expect(resolved.warning).not.toContain("direnv allow");
  });

  it("gives direnv the user's home directories even when the launch passes only a PATH", async () => {
    const workspace = await scratchWorkspace();
    const fake = await fakeDirenv(
      workspace,
      `case "$1" in
  export)
    if [ -n "\${HOME:-}" ] && [ -n "\${XDG_CONFIG_HOME:-}" ]; then
      printf '{"FOO":"bar"}\\n'
    else
      printf "direnv: error couldn't find a configuration directory for direnv\\n" >&2
      exit 1
    fi
    ;;
esac`,
    );
    const resolve = createWorkspaceEnvironmentResolver(
      runWorkspaceEnvironmentCommand,
    );

    const resolved = await resolve({
      environment: { allow: false, mode: "direnv" },
      env: { PATH: fake.env.PATH, XDG_CONFIG_HOME: "/home/user/.config" },
      path: fake.workspace,
    });

    expect(resolved).toEqual({ env: { FOO: "bar" }, warning: null });
  });
});
