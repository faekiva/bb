#!/usr/bin/env node
// Fork-only: decide which suites `.github/workflows/fork-pr-gate.yml` runs.
//
// The gate is a required check, so its decision is load-bearing in both
// directions. A wrong "nothing changed" passes a broken tree; a wrong
// "everything" is not runnable here at all, because upstream spreads these
// suites over 8-vCPU runners and this fork has a 4-core `ubuntu-latest`. The
// two tiers below are what that budget buys:
//
//   checks  lint + typecheck. Cheap (about 35s for all 52 plugins), so a change
//           to anything shared runs it everywhere: a shared package that stops
//           typechecking breaks every plugin that imports it.
//   tests   the vitest suites. Expensive and CPU-bound, so they run only for
//           the plugins and packages a change actually touches. Running all 52
//           concurrently on 4 cores makes their own 5s test timeouts expire,
//           which is a red gate nobody can act on.
//
// Docs, agent notes, and the workflows themselves match neither tier: they
// cannot break a suite, so they pass in seconds and still report.
import { appendFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// A path matching any of these can change how every plugin builds or runs.
const SHARED_PATHS = [
  /^packages\//,
  /^apps\//,
  /^scripts\//,
  /^\.github\/actions\//,
  /^vitest[^/]*\.ts$/,
  /^turbo\.json$/,
  /^pnpm-lock\.yaml$/,
  /^pnpm-workspace\.yaml$/,
  /^package\.json$/,
  /^tsconfig[^/]*\.json$/,
  /^\.oxlintrc[^/]*\.json$/,
];

const PLUGIN_PATH = /^plugins\/([^/]+)\//;
const PACKAGE_PATH = /^packages\/([^/]+)\//;
const SAFE_DIR = /^[a-z0-9][a-z0-9._-]*$/;

export function allPluginDirs(repoRoot = REPO_ROOT) {
  const dir = path.join(repoRoot, "plugins");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && SAFE_DIR.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

function knownDirs(kind, candidates, repoRoot) {
  return [...candidates]
    .filter((name) => SAFE_DIR.test(name) && existsSync(path.join(repoRoot, kind, name)))
    .sort()
    .map((name) => `${kind}/${name}`);
}

export function selectScope(changedPaths, repoRoot = REPO_ROOT) {
  const plugins = new Set();
  const packages = new Set();
  let shared = changedPaths.length === 0;

  for (const changed of changedPaths) {
    const plugin = PLUGIN_PATH.exec(changed);
    if (plugin !== null) plugins.add(plugin[1]);
    const pkg = PACKAGE_PATH.exec(changed);
    if (pkg !== null) packages.add(pkg[1]);
    if (SHARED_PATHS.some((pattern) => pattern.test(changed))) shared = true;
  }

  const touched = [
    ...knownDirs("plugins", plugins, repoRoot),
    ...knownDirs("packages", packages, repoRoot),
  ];
  const checkDirs = shared
    ? allPluginDirs(repoRoot).map((dir) => `plugins/${dir}`)
    : touched;

  const reason =
    changedPaths.length === 0
      ? "no changed paths were resolved, so checks run for every plugin"
      : shared
        ? "a shared package, config, or toolchain file changed, so checks run for every plugin"
        : touched.length === 0
          ? "no plugin or package source changed"
          : "only the changed plugins and packages";

  return { checkDirs, testDirs: touched, shared, reason };
}

function changedPathsFromGit(base, head) {
  const output = execFileSync(
    "git",
    ["diff", "--name-only", "--no-renames", `${base}..${head}`],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

const SELF_TEST_CASES = [
  {
    name: "one plugin",
    changed: ["plugins/thread-list/app.tsx"],
    expect: {
      checkDirs: ["plugins/thread-list"],
      testDirs: ["plugins/thread-list"],
      reason: "only the changed plugins and packages",
    },
  },
  {
    name: "docs, agents, and workflow files select nothing",
    changed: ["docs/configuration.md", "AGENTS.md", ".agents/plans/x/requirements.md"],
    expect: { checkDirs: [], testDirs: [], reason: "no plugin or package source changed" },
  },
  {
    name: "the lockfile widens checks but not tests",
    changed: ["plugins/thread-list/app.tsx", "pnpm-lock.yaml"],
    expect: { checkDirsAll: true, testDirs: ["plugins/thread-list"] },
  },
  {
    name: "a shared package widens checks to every plugin and tests itself",
    changed: ["packages/plugin-sdk/src/app.ts"],
    expect: { checkDirsAll: true, testDirs: ["packages/plugin-sdk"] },
  },
  {
    name: "an unresolvable diff widens checks",
    changed: [],
    expect: { checkDirsAll: true, testDirs: [] },
  },
];

function selfTest() {
  const failures = [];
  const every = allPluginDirs().map((dir) => `plugins/${dir}`);
  for (const testCase of SELF_TEST_CASES) {
    const result = selectScope(testCase.changed);
    const expect = testCase.expect;
    const wanted = expect.checkDirsAll === true ? every : (expect.checkDirs ?? []);
    if (result.checkDirs.join(" ") !== wanted.join(" ")) {
      failures.push(`${testCase.name}: expected checks "${wanted.join(" ")}", got "${result.checkDirs.join(" ")}"`);
    }
    if (expect.testDirs !== undefined && result.testDirs.join(" ") !== expect.testDirs.join(" ")) {
      failures.push(`${testCase.name}: expected tests "${expect.testDirs.join(" ")}", got "${result.testDirs.join(" ")}"`);
    }
    if (expect.reason !== undefined && result.reason !== expect.reason) {
      failures.push(`${testCase.name}: expected reason "${expect.reason}", got "${result.reason}"`);
    }
  }
  if (failures.length > 0) {
    for (const failure of failures) console.error(`select-scope self-test: ${failure}`);
    return false;
  }
  console.log(`select-scope self-test: ${SELF_TEST_CASES.length} cases pass`);
  return true;
}

function parseArgs(argv) {
  const args = { base: "", head: "HEAD" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--self-test") {
      args.selfTest = true;
    } else if (arg === "--base") {
      args.base = argv[index + 1] ?? "";
      index += 1;
    } else if (arg === "--head") {
      args.head = argv[index + 1] ?? "HEAD";
      index += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.selfTest === true) {
    process.exitCode = selfTest() ? 0 : 1;
    return;
  }
  let scope;
  if (args.base === "") {
    scope = selectScope([]);
  } else {
    try {
      const changed = changedPathsFromGit(args.base, args.head);
      console.log(`changed paths: ${changed.length}`);
      for (const changedPath of changed) console.log(`  ${changedPath}`);
      scope = selectScope(changed);
    } catch (error) {
      console.log(`git diff ${args.base}..${args.head} failed: ${error.message.split("\n")[0]}`);
      scope = selectScope([]);
    }
  }
  console.log(`scope: ${scope.reason}`);
  console.log(`  checks: ${scope.checkDirs.length === 0 ? "(none)" : scope.checkDirs.join(" ")}`);
  console.log(`  tests: ${scope.testDirs.length === 0 ? "(none)" : scope.testDirs.join(" ")}`);
  writeOutputs(scope);
}

function writeOutputs(scope) {
  const outputPath = process.env.GITHUB_OUTPUT;
  const lines = [
    `check_dirs=${scope.checkDirs.join(" ")}`,
    `test_dirs=${scope.testDirs.join(" ")}`,
    `needs_work=${scope.checkDirs.length === 0 && scope.testDirs.length === 0 ? 0 : 1}`,
    `reason=${scope.reason}`,
  ];
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  const summary = [
    "### Fork PR gate scope",
    "",
    `- Decision: ${scope.reason}`,
    `- Lint and typecheck: ${scope.checkDirs.length === 0 ? "(none)" : scope.checkDirs.join(", ")}`,
    `- Tests: ${scope.testDirs.length === 0 ? "(none)" : scope.testDirs.join(", ")}`,
  ].join("\n");
  if (outputPath !== undefined && outputPath !== "") {
    appendFileSync(outputPath, `${lines.join("\n")}\n`);
  } else {
    for (const line of lines) console.log(line);
  }
  if (summaryPath !== undefined && summaryPath !== "") {
    appendFileSync(summaryPath, `${summary}\n`);
  }
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  main();
}
