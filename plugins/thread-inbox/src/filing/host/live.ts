import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { experimental_spawnPortableOutputProcess } from "@get-bb/plugin-sdk/host";
import type { CommandResult, CommandRunner, FilingHostDeps } from "./entry.js";
import type { FilingFs } from "./plan-files.js";

const COMMAND_TIMEOUT_MS = 120_000;

const fs: FilingFs = {
  async exists(path): Promise<boolean> {
    try {
      await stat(path);
      return true;
    } catch {
      return false;
    }
  },
  async isDirectory(path): Promise<boolean> {
    try {
      return (await stat(path)).isDirectory();
    } catch {
      return false;
    }
  },
  readdir: (path) => readdir(path),
  readFile: (path) => readFile(path, "utf8"),
};

export const runCommand: CommandRunner = (argv, options) =>
  new Promise<CommandResult>((resolve, reject) => {
    const command = argv[0];
    if (command === undefined) {
      reject(new Error("no command to run"));
      return;
    }
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(process.env)) {
      if (value !== undefined) env[name] = value;
    }
    Object.assign(env, options.env);
    const child = experimental_spawnPortableOutputProcess({
      command,
      args: [...argv.slice(1)],
      cwd: options.cwd,
      env,
    });
    const stdout: string[] = [];
    const stderr: string[] = [];
    child.stdout.on("data", (chunk: Buffer) => {
      stdout.push(chunk.toString("utf8"));
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr.push(chunk.toString("utf8"));
    });
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(
        new Error(`${command} did not finish within ${COMMAND_TIMEOUT_MS} ms`),
      );
    }, COMMAND_TIMEOUT_MS);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({
        code: code ?? 1,
        stdout: stdout.join(""),
        stderr: stderr.join(""),
      });
    });
  });

export const liveFilingHostDeps: FilingHostDeps = {
  fs,
  run: runCommand,
  env: (name) => process.env[name],
  homedir,
  fetch: (input, init) => fetch(input, init),
};
