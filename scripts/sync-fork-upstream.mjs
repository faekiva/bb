#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PROTOCOL_PATH = "packages/host-daemon-contract/src/protocol.ts";
const CONTRACT_TEST_PATH = "packages/host-daemon-contract/test/contract.test.ts";
const FINGERPRINT_PATH = "packages/host-daemon-contract/protocol-fingerprint.json";
const WIRE_FINGERPRINT_PATH = "packages/host-daemon-contract/test/wire-fingerprint.ts";
const GENERATED_PATHS = [
  PROTOCOL_PATH,
  CONTRACT_TEST_PATH,
  FINGERPRINT_PATH,
  WIRE_FINGERPRINT_PATH,
];
const AGENTS_PATH = "AGENTS.md";
const SELF_PATH = "scripts/sync-fork-upstream.mjs";
const FORK_OVERLAY_PATH = "scripts/fork-protocol.json";
const GENERATED_TRAILER = "Fork-Sync-Generated: protocol";
const FORK_WORKFLOW_PATTERN = /^\.github\/workflows\/fork-[^/]+\.ya?ml$/u;
const PROTOCOL_OFFSET = 10_000;
const CONFLICT_ROUND_LIMIT = 40;
const REBASE_OPTIONS = ["-c", "rerere.enabled=false"];

const scriptDir = dirname(fileURLToPath(import.meta.url));

function resolveRepo() {
  const explicit = process.env.FORK_SYNC_REPO;
  if (explicit) return explicit;
  const candidates = [process.cwd(), dirname(scriptDir)];
  const found = candidates.find((candidate) => existsSync(join(candidate, ".git")));
  if (found === undefined) {
    throw new Error(
      `no git checkout found among ${candidates.join(", ")}; set FORK_SYNC_REPO`,
    );
  }
  return found;
}

const repo = resolveRepo();
const baseDir = join(tmpdir(), "bb-fork-sync");
const scratch = process.env.FORK_SYNC_WORKTREE ?? join(baseDir, "worktree");
const reportPath = process.env.FORK_SYNC_REPORT ?? join(baseDir, "last-failure.txt");
const dryRun = process.env.FORK_SYNC_DRY_RUN === "1";

class Escalate extends Error {
  constructor(reason) {
    super(reason);
    this.name = "Escalate";
  }
}

function git(args, cwd = repo, env = {}) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_EDITOR: "true", GIT_TERMINAL_PROMPT: "0", ...env },
  });
  return {
    ok: result.status === 0,
    out: result.stdout ?? "",
    err: (result.stderr ?? "").trim(),
  };
}

function mustGit(args, cwd = repo) {
  const result = git(args, cwd);
  if (!result.ok) {
    throw new Error(`git ${args.join(" ")} failed: ${result.err || "(no stderr)"}`);
  }
  return result.out;
}

function lines(text) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function grouped(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/gu, "_");
}

function readProtocolVersion(source, label) {
  const match = source.match(
    /export const HOST_DAEMON_PROTOCOL_VERSION = ([\d_]+) as const;/u,
  );
  if (!match) {
    throw new Escalate(`cannot read HOST_DAEMON_PROTOCOL_VERSION from ${label}`);
  }
  return Number(match[1].replaceAll("_", ""));
}

function replaceOnce(source, pattern, replacement, label) {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const found = source.match(new RegExp(pattern.source, flags));
  if (found === null || found.length !== 1) {
    throw new Escalate(
      `generating the fork's protocol files: expected exactly one ${label} in upstream's file, found ${found === null ? 0 : found.length}`,
    );
  }
  return source.replace(pattern, replacement);
}

function generateProtocol(source, upstreamVersion, target) {
  return replaceOnce(
    source,
    new RegExp(`export const HOST_DAEMON_PROTOCOL_VERSION = ${upstreamVersion} as const;`, "u"),
    `export const HOST_DAEMON_PROTOCOL_VERSION = ${grouped(target)} as const;`,
    `HOST_DAEMON_PROTOCOL_VERSION = ${upstreamVersion} declaration in ${PROTOCOL_PATH}`,
  );
}

function parseForkOverlay(source, label) {
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new Escalate(`${label} is not valid JSON`);
  }
  const bumps = parsed?.protocolBumps;
  if (!Number.isInteger(bumps) || bumps < 0) {
    throw new Escalate(`${label} must declare a non-negative integer protocolBumps`);
  }
  const names = (key) => {
    const value = parsed?.[key];
    if (
      !Array.isArray(value) ||
      value.some((item) => typeof item !== "string" || item.length === 0)
    ) {
      throw new Escalate(`${label} must declare ${key} as an array of non-empty strings`);
    }
    return value;
  };
  const entries = parsed?.optionalFieldEntries;
  if (
    typeof entries !== "object" ||
    entries === null ||
    Array.isArray(entries) ||
    Object.values(entries).some(
      (reason) => typeof reason !== "string" || reason.trim().length === 0,
    )
  ) {
    throw new Escalate(
      `${label} must declare optionalFieldEntries as a map of field path to reason`,
    );
  }
  return {
    protocolBumps: bumps,
    wireSurfaceExports: names("wireSurfaceExports"),
    wireSurfaceProperties: names("wireSurfaceProperties"),
    optionalFieldEntries: entries,
  };
}

function renderOptionalFieldEntries(entries) {
  return Object.keys(entries)
    .sort()
    .map((key) => `  ${JSON.stringify(key)}:\n    ${JSON.stringify(entries[key])},`)
    .join("\n");
}

function withForkOptionalFields(source, entries) {
  const anchor =
    "const INTENTIONAL_OPTIONAL_HOST_DAEMON_FIELDS: Record<string, string> = {\n";
  if (Object.keys(entries).length === 0) return source;
  const parts = source.split(anchor);
  if (parts.length !== 2) {
    throw new Escalate(
      `generating the fork's protocol files: expected exactly one ${anchor.trim()} declaration in ${CONTRACT_TEST_PATH}`,
    );
  }
  return `${parts[0]}${anchor}${renderOptionalFieldEntries(entries)}\n${parts[1]}`;
}

function generateContractTest(source, upstreamVersion, target, overlay) {
  const withAllowlist = withForkOptionalFields(source, overlay.optionalFieldEntries);
  const pattern = new RegExp(
    `^(\\s*)expect\\(contract\\.isCompatibleHostDaemonProtocolVersion\\(${upstreamVersion}\\)\\)\\.toBe\\(true\\);$`,
    "mu",
  );
  if (!pattern.test(withAllowlist)) return withAllowlist;
  const rejected = [
    `${upstreamVersion}`,
    ...(overlay.protocolBumps > 0
      ? [grouped(PROTOCOL_OFFSET + upstreamVersion)]
      : []),
  ];
  const assertions = rejected
    .map(
      (version) =>
        `$1expect(contract.isCompatibleHostDaemonProtocolVersion(${version})).toBe(false);`,
    )
    .join("\n");
  return replaceOnce(
    withAllowlist,
    pattern,
    `${assertions}\n$1expect(contract.isCompatibleHostDaemonProtocolVersion(${grouped(target)})).toBe(true);`,
    `compatibility assertion for ${upstreamVersion} in ${CONTRACT_TEST_PATH}`,
  );
}

function generateFingerprint(source, upstreamVersion, target) {
  const record = JSON.parse(source);
  if (record.protocolVersion !== upstreamVersion) {
    throw new Escalate(
      `${FINGERPRINT_PATH} records protocol ${record.protocolVersion}, but upstream's protocol.ts says ${upstreamVersion}`,
    );
  }
  return `${JSON.stringify({ ...record, protocolVersion: target }, null, 2)}\n`;
}

function generateWireFingerprint(source, overlay) {
  const withCall = replaceOnce(
    source,
    /\.update\(JSON\.stringify\(wireSurface\(\)\)\)/u,
    ".update(JSON.stringify(upstreamWireSurface()))",
    `.update(JSON.stringify(wireSurface())) call in ${WIRE_FINGERPRINT_PATH}`,
  );
  return `${withCall.trimEnd()}

const FORK_PROTOCOL_OFFSET = ${grouped(PROTOCOL_OFFSET)};
const FORK_PROTOCOL_BUMPS = ${overlay.protocolBumps};
const FORK_WIRE_EXPORTS: readonly string[] = ${JSON.stringify(overlay.wireSurfaceExports)};
const FORK_WIRE_PROPERTIES: readonly string[] = ${JSON.stringify(overlay.wireSurfaceProperties)};

function upstreamWireSurface(): Record<string, unknown> {
  const surface: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(wireSurface())) {
    if (FORK_WIRE_EXPORTS.includes(key)) continue;
    surface[key] =
      value === contract.HOST_DAEMON_PROTOCOL_VERSION
        ? value - FORK_PROTOCOL_OFFSET - FORK_PROTOCOL_BUMPS
        : withoutForkProperties(value);
  }
  return surface;
}

function withoutForkProperties(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => withoutForkProperties(entry));
  }
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (key === "properties" && typeof entry === "object" && entry !== null) {
      const kept = Object.fromEntries(
        Object.entries(withoutForkProperties(entry) as Record<string, unknown>).filter(
          ([name]) => !FORK_WIRE_PROPERTIES.includes(name),
        ),
      );
      if (Object.keys(kept).length > 0) out[key] = kept;
      continue;
    }
    if (key === "required" && Array.isArray(entry)) {
      const kept = entry.filter(
        (name) => !FORK_WIRE_PROPERTIES.includes(String(name)),
      );
      if (kept.length > 0) out[key] = kept;
      continue;
    }
    out[key] = withoutForkProperties(entry);
  }
  return out;
}
`;
}

function generatedFiles(ref, cwd, overlay) {
  const read = (path) => mustGit(["show", `${ref}:${path}`], cwd);
  const upstreamVersion = readProtocolVersion(read(PROTOCOL_PATH), `${ref}:${PROTOCOL_PATH}`);
  const target = PROTOCOL_OFFSET + upstreamVersion + overlay.protocolBumps;
  return {
    upstreamVersion,
    target,
    protocolBumps: overlay.protocolBumps,
    files: new Map([
      [PROTOCOL_PATH, generateProtocol(read(PROTOCOL_PATH), upstreamVersion, target)],
      [
        CONTRACT_TEST_PATH,
        generateContractTest(read(CONTRACT_TEST_PATH), upstreamVersion, target, overlay),
      ],
      [FINGERPRINT_PATH, generateFingerprint(read(FINGERPRINT_PATH), upstreamVersion, target)],
      [WIRE_FINGERPRINT_PATH, generateWireFingerprint(read(WIRE_FINGERPRINT_PATH), overlay)],
    ]),
  };
}

function writeGenerated(cwd, generated) {
  for (const [path, content] of generated.files) {
    writeFileSync(join(cwd, path), content, "utf8");
  }
}

function commitGenerated(cwd, generated, upstreamTip) {
  writeGenerated(cwd, generated);
  mustGit(["add", "--", ...GENERATED_PATHS], cwd);
  if (git(["diff", "--cached", "--quiet"], cwd).ok) return false;
  const message = [
    `Pin the fork's host-daemon protocol to ${grouped(generated.target)}`,
    "",
    `Generated by ${SELF_PATH} from upstream ${upstreamTip.slice(0, 9)} (protocol ${generated.upstreamVersion}):`,
    `${grouped(PROTOCOL_OFFSET)} + upstream's version + the ${generated.protocolBumps} bump(s) declared in ${FORK_OVERLAY_PATH}, in protocol.ts and protocol-fingerprint.json,`,
    "the bare upstream version asserted incompatible in the contract test with the fork's own",
    `optional-field reasons from ${FORK_OVERLAY_PATH}, and the wire fingerprint hashed with the`,
    "fork's declared exports, properties and protocol offset removed so upstream's recorded",
    "sha256 holds. The next sync drops this commit and generates it again from upstream's files.",
    "",
    GENERATED_TRAILER,
  ].join("\n");
  mustGit(["commit", "-q", "-m", message], cwd);
  return true;
}

function describeContract() {
  return {
    generatedPaths: [...GENERATED_PATHS],
    generatedCommit: `every sync drops the previous commit carrying "${GENERATED_TRAILER}" and generates a new one at the tip from upstream/main's own files; \`node ${SELF_PATH} --write-protocol\` writes the same files into the current checkout`,
    conflictResolutions: [
      `${GENERATED_PATHS.join(", ")}: take upstream's side; the generated commit re-applies the fork's protocol`,
      `${AGENTS_PATH}: take the fork's side; the fork owns that file`,
      "any other path: escalate, because the fork edits it and upstream changed it, so the merge is a real one",
    ],
    protocolRule: `HOST_DAEMON_PROTOCOL_VERSION = ${grouped(PROTOCOL_OFFSET)} + upstream's value + the fork's declared bumps in ${FORK_OVERLAY_PATH}, recorded the same in protocol-fingerprint.json; the contract test asserts the bare upstream value false and carries the fork's own optional-field reasons from that overlay; the wire fingerprint removes the fork's declared exports, declared properties and both offsets so upstream's recorded sha256 holds`,
    verification: [
      "git log --no-merges upstream/main..HEAD holds the fork's previous non-generated commits plus one generated commit",
      "git diff --name-only upstream/main..HEAD names no file outside what the fork changed before the rebase, plus the generated paths",
      "every generated path at HEAD equals what the generator produces from upstream/main",
      `HEAD:${AGENTS_PATH} still contains "## Fork Policy"`,
    ],
    push: "git push --force-with-lease=main:<the report's origin/main sha> origin HEAD:main",
    afterPush: "disable every active GitHub workflow on origin whose file is not .github/workflows/fork-*.yml",
    escalation:
      "a refusal that starts the escalation automation exits 0: the escalation thread owns the rebase, and a failed run is retried about a minute later, rebuilding the scratch worktree under it; a refusal that could not start it exits 2",
    checkout:
      "reset --hard <new origin/main> only when the checkout is clean, on main, and holds no commit missing from the new tip",
  };
}

function resolveConflict(path) {
  if (GENERATED_PATHS.includes(path)) return { stage: 2, path };
  if (path === AGENTS_PATH) return { stage: 3, path };
  throw new Escalate(
    `upstream changed ${path}, which the fork edits; merge the two by hand`,
  );
}

function writeStage(context, { stage, path }) {
  const shown = git(["show", `:${stage}:${path}`], context.scratch);
  if (!shown.ok) {
    throw new Escalate(
      `${path} was deleted on one side (no stage ${stage}); a modify/delete conflict needs a human`,
    );
  }
  writeFileSync(join(context.scratch, path), shown.out, "utf8");
}

function prepareScratch(context) {
  if (existsSync(scratch)) {
    const removed = git(["worktree", "remove", "--force", scratch]);
    if (!removed.ok) rmSync(scratch, { recursive: true, force: true });
  }
  git(["worktree", "prune"]);
  mustGit(["worktree", "add", "--force", "--detach", scratch, context.oldMain]);
}

function sequenceEditor(dropped) {
  const directory = mkdtempSync(join(tmpdir(), "bb-fork-sync-todo-"));
  const file = join(directory, "drop-generated.mjs");
  writeFileSync(
    file,
    `import { readFileSync, writeFileSync } from "node:fs";
const dropped = ${JSON.stringify(dropped)};
const todo = process.argv[2];
const edited = readFileSync(todo, "utf8")
  .split("\\n")
  .map((line) => {
    const match = line.match(/^pick ([0-9a-f]+) /u);
    if (match && dropped.some((sha) => sha.startsWith(match[1]))) return \`drop \${line.slice(5)}\`;
    return line;
  })
  .join("\\n");
writeFileSync(todo, edited);
`,
    "utf8",
  );
  return { command: `${JSON.stringify(process.execPath)} ${JSON.stringify(file)}`, directory };
}

function rebase(context) {
  const resolved = new Set();
  const editor = sequenceEditor(context.previousGenerated);
  try {
    let result = git(
      [...REBASE_OPTIONS, "rebase", "-i", "--empty=drop", "upstream/main"],
      context.scratch,
      { GIT_SEQUENCE_EDITOR: editor.command },
    );
    let round = 0;
    while (!result.ok) {
      round += 1;
      if (round > CONFLICT_ROUND_LIMIT) {
        throw new Escalate(`rebase did not converge within ${CONFLICT_ROUND_LIMIT} conflict rounds`);
      }
      const unmerged = lines(
        mustGit(["diff", "--name-only", "--diff-filter=U"], context.scratch),
      );
      if (unmerged.length === 0) {
        const staged = mustGit(["diff", "--cached", "--name-only"], context.scratch).trim();
        if (staged.length === 0) {
          throw new Escalate(
            `rebase stopped without conflicts: ${result.err.split("\n").at(-1) ?? "(no stderr)"}`,
          );
        }
      } else {
        const resolutions = unmerged.map((path) => resolveConflict(path));
        for (const resolution of resolutions) {
          writeStage(context, resolution);
          resolved.add(resolution.path);
        }
        mustGit(["add", "--", ...unmerged], context.scratch);
      }
      result = git([...REBASE_OPTIONS, "rebase", "--continue"], context.scratch);
    }
  } finally {
    rmSync(editor.directory, { recursive: true, force: true });
  }
  return resolved;
}

function verify(context, generated) {
  const changed = lines(
    mustGit(["diff", "--name-only", "upstream/main..HEAD"], context.scratch),
  );
  const before = new Set([...context.changedBefore, ...GENERATED_PATHS]);
  const unexpected = changed.filter((path) => !before.has(path));
  if (unexpected.length > 0) {
    throw new Escalate(
      `the rebased tip changes files the fork did not change before the rebase: ${unexpected.join(", ")}`,
    );
  }
  for (const [path, content] of generated.files) {
    const actual = mustGit(["show", `HEAD:${path}`], context.scratch);
    if (actual !== content) {
      throw new Escalate(`HEAD:${path} differs from what the generator produces from upstream/main`);
    }
  }
  const commits = lines(
    mustGit(["log", "--format=%s", "--no-merges", "upstream/main..HEAD"], context.scratch),
  );
  const expected = context.forkCommitCount + (context.generatedCommitted ? 1 : 0);
  if (commits.length !== expected) {
    throw new Escalate(
      `expected ${expected} fork commits on top of upstream (${context.forkCommitCount} carried over${context.generatedCommitted ? " + the generated protocol commit" : ""}), found ${commits.length}; a commit upstream already contains is dropped as empty: ${commits.join(" | ")}`,
    );
  }
  const agentsSource = mustGit(["show", `HEAD:${AGENTS_PATH}`], context.scratch);
  if (!agentsSource.includes("## Fork Policy")) {
    throw new Escalate("the rebased AGENTS.md lost the fork's Fork Policy section");
  }
}

function push(context) {
  if (dryRun) return "not pushed (dry run)";
  const result = git(
    ["push", `--force-with-lease=main:${context.oldMain}`, "origin", "HEAD:main"],
    context.scratch,
  );
  if (!result.ok) {
    throw new Escalate(
      `push rejected: ${result.err.split("\n").at(-1) ?? "(no stderr)"}; origin/main may have moved`,
    );
  }
  return "pushed";
}

function originRepoSlug() {
  const url = mustGit(["remote", "get-url", "origin"]).trim();
  const match = url.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/u);
  return match === null ? null : `${match[1]}/${match[2]}`;
}

function disableUpstreamWorkflows() {
  if (dryRun) return "not touched (dry run)";
  const gh = process.env.FORK_SYNC_GH ?? "gh";
  const slug = originRepoSlug();
  if (slug === null) {
    return `could not read a GitHub owner/repo from origin's url: ${mustGit(["remote", "get-url", "origin"]).trim()}`;
  }
  const listed = spawnSync(
    gh,
    ["api", `repos/${slug}/actions/workflows`, "--paginate", "--jq", '.workflows[] | select(.state == "active") | "\\(.id) \\(.path)"'],
    { cwd: repo, encoding: "utf8" },
  );
  if (listed.status !== 0) {
    return `could not list workflows: ${(listed.stderr ?? listed.error?.message ?? "").trim()}`;
  }
  const disabled = [];
  const failed = [];
  for (const line of lines(listed.stdout)) {
    const [id, path] = line.split(" ");
    if (FORK_WORKFLOW_PATTERN.test(path)) continue;
    const result = spawnSync(
      gh,
      ["api", "-X", "PUT", `repos/${slug}/actions/workflows/${id}/disable`],
      { cwd: repo, encoding: "utf8" },
    );
    (result.status === 0 ? disabled : failed).push(path);
  }
  const parts = [];
  if (disabled.length > 0) parts.push(`disabled ${disabled.join(", ")}`);
  if (failed.length > 0) parts.push(`could not disable ${failed.join(", ")}`);
  return parts.length === 0 ? "only fork workflows active" : parts.join("; ");
}

function syncCheckout(context) {
  if (dryRun) return "not touched (dry run)";
  const dirty = mustGit(["status", "--porcelain"]).trim();
  const branch = git(["symbolic-ref", "--short", "HEAD"]);
  if (dirty.length > 0 || !branch.ok || branch.out.trim() !== "main") {
    return "left alone (checkout is dirty or not on main)";
  }
  const head = mustGit(["rev-parse", "HEAD"]).trim();
  const behindOldMain = git(["merge-base", "--is-ancestor", head, context.oldMain]).ok;
  const unique = lines(mustGit(["cherry", context.newTip, head])).filter((line) =>
    line.startsWith("+"),
  );
  if (!behindOldMain && unique.length > 0) {
    return `left alone (checkout holds ${unique.length} commit(s) missing from the new tip)`;
  }
  mustGit(["reset", "--hard", context.newTip]);
  return "reset to the new tip";
}

function cleanup(context) {
  const removed = git(["worktree", "remove", "--force", context.scratch]);
  if (!removed.ok) {
    rmSync(context.scratch, { recursive: true, force: true });
    git(["worktree", "prune"]);
  }
}

function triggerEscalation() {
  const automationId = process.env.FORK_SYNC_ESCALATION_AUTOMATION_ID;
  const projectId = process.env.BB_PROJECT_ID;
  if (!automationId || !projectId) {
    return {
      detail: "escalation not triggered (FORK_SYNC_ESCALATION_AUTOMATION_ID or BB_PROJECT_ID unset)",
      started: false,
    };
  }
  const cli = process.env.BB_CLI ?? "bb";
  const args = ["automation", "run", automationId, "--project", projectId];
  const runId = process.env.BB_AUTOMATION_RUN_ID;
  if (runId) args.push("--idempotency-key", `fork-sync-${runId}`);
  const result = spawnSync(cli, args, { encoding: "utf8" });
  if (result.status === 0) {
    return { detail: `escalation automation ${automationId} started`, started: true };
  }
  return {
    detail: `escalation trigger failed: ${(result.stderr ?? result.error?.message ?? "").trim()}`,
    started: false,
  };
}

function buildReport(reason, context) {
  const details = [
    `reason: ${reason}`,
    `origin/main: ${context.oldMain}`,
    `upstream/main: ${context.upstreamTip}`,
    `upstream protocol version: ${context.upstreamVersion ?? "unknown"}`,
    `fork protocol version: ${context.forkVersion ?? "unknown"}`,
    `target protocol version: ${context.targetVersion === undefined ? "unknown" : grouped(context.targetVersion)}`,
    `failed worktree: ${context.scratch}`,
    `run: ${process.env.BB_AUTOMATION_RUN_ID ?? "manual"}`,
  ];
  if (existsSync(context.scratch)) {
    const unmerged = lines(
      git(["diff", "--name-only", "--diff-filter=U", "--", "."], context.scratch).out,
    );
    if (unmerged.length > 0) details.push(`unmerged: ${unmerged.join(", ")}`);
    const status = lines(git(["status", "--porcelain"], context.scratch).out);
    if (status.length > 0) details.push(`worktree status: ${status.join(" | ")}`);
    const stop = git(["rebase", "--show-current-patch=diff"], context.scratch);
    if (stop.ok && stop.out.trim().length > 0) {
      details.push(`stopped patch:\n${stop.out.trim().split("\n").slice(0, 120).join("\n")}`);
    }
  }
  const contract = describeContract();
  details.push(`generated paths: ${contract.generatedPaths.join(", ")}`);
  details.push(`generated commit: ${contract.generatedCommit}`);
  details.push(`conflict resolutions: ${contract.conflictResolutions.join(" | ")}`);
  details.push(`protocol rule: ${contract.protocolRule}`);
  details.push(`verification: ${contract.verification.join(" | ")}`);
  details.push(`push: ${contract.push}`);
  details.push(`after push: ${contract.afterPush}`);
  details.push(`escalation: ${contract.escalation}`);
  details.push(`checkout: ${contract.checkout}`);
  details.push(`contract source: node ${SELF_PATH} --describe, in a checkout of origin/main`);
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, `${details.join("\n")}\n`, "utf8");
  return details;
}

function report(prefix, reason, context, trailing = []) {
  const details = buildReport(reason, context);
  return [`${prefix}: ${reason}`, ...details, `report: ${reportPath}`, ...trailing]
    .filter((line) => line.length > 0)
    .join("\n");
}

function main(context) {
  mustGit(["fetch", "upstream", "--prune"]);
  mustGit(["fetch", "origin", "--prune"]);
  context.oldMain = mustGit(["rev-parse", "origin/main"]).trim();
  context.upstreamTip = mustGit(["rev-parse", "upstream/main"]).trim();
  const behind = Number(
    mustGit(["rev-list", "--count", "origin/main..upstream/main"]).trim(),
  );
  if (behind === 0) return "";
  const overlay = parseForkOverlay(
    mustGit(["show", `origin/main:${FORK_OVERLAY_PATH}`]),
    `origin/main's ${FORK_OVERLAY_PATH}`,
  );
  const generated = generatedFiles(context.upstreamTip, repo, overlay);
  context.upstreamVersion = generated.upstreamVersion;
  context.targetVersion = generated.target;
  context.forkVersion = readProtocolVersion(
    mustGit(["show", `origin/main:${PROTOCOL_PATH}`]),
    "origin/main's protocol.ts",
  );
  if (context.forkVersion > context.targetVersion) {
    throw new Escalate(
      `the fork's protocol ${context.forkVersion} is ahead of ${grouped(PROTOCOL_OFFSET)} + upstream's ${context.upstreamVersion} + the ${overlay.protocolBumps} bump(s) declared in ${FORK_OVERLAY_PATH}; raise protocolBumps there with the wire change that justified the fork's bump`,
    );
  }
  const base = mustGit(["merge-base", "origin/main", "upstream/main"]).trim();
  context.changedBefore = lines(mustGit(["diff", "--name-only", `${base}..origin/main`]));
  context.previousGenerated = lines(
    mustGit([
      "log",
      "--format=%H",
      "--no-merges",
      "--fixed-strings",
      `--grep=${GENERATED_TRAILER}`,
      "upstream/main..origin/main",
    ]),
  );
  context.forkCommitCount =
    Number(
      mustGit(["rev-list", "--count", "--no-merges", "upstream/main..origin/main"]).trim(),
    ) - context.previousGenerated.length;

  prepareScratch(context);
  context.scratch = scratch;
  const resolved = rebase(context);
  context.generatedCommitted = commitGenerated(context.scratch, generated, context.upstreamTip);
  verify(context, generated);
  context.newTip = mustGit(["rev-parse", "HEAD"], context.scratch).trim();
  const pushResult = push(context);
  const workflowResult = disableUpstreamWorkflows();
  const checkoutResult = syncCheckout(context);
  cleanup(context);

  return [
    `Fork sync: ${behind} upstream commits rebased under ${context.forkCommitCount} fork commits; ${pushResult}`,
    `origin/main ${context.oldMain.slice(0, 9)} -> ${context.newTip.slice(0, 9)}`,
    `protocol version: ${grouped(context.forkVersion)} -> ${grouped(context.targetVersion)} (upstream ${context.upstreamVersion})`,
    resolved.size === 0 ? "conflicts: none" : `conflicts resolved: ${[...resolved].sort().join(", ")}`,
    `workflows: ${workflowResult}`,
    `checkout: ${checkoutResult}`,
  ].join("\n");
}

const context = { repo, oldMain: "", upstreamTip: "", scratch, newTip: "" };
if (process.argv.includes("--describe")) {
  process.stdout.write(`${JSON.stringify(describeContract(), null, 2)}\n`);
} else if (process.argv.includes("--write-protocol")) {
  const ref = process.env.FORK_SYNC_UPSTREAM_REF ?? "upstream/main";
  const generated = generatedFiles(
    ref,
    process.cwd(),
    parseForkOverlay(
      readFileSync(join(process.cwd(), FORK_OVERLAY_PATH), "utf8"),
      FORK_OVERLAY_PATH,
    ),
  );
  writeGenerated(process.cwd(), generated);
  process.stdout.write(
    `wrote ${GENERATED_PATHS.join(", ")} for protocol ${grouped(generated.target)} from ${ref}\n`,
  );
} else {
  try {
    const summary = main(context);
    if (summary.length > 0) process.stdout.write(`${summary}\n`);
  } catch (error) {
    if (error instanceof Escalate) {
      const escalation = triggerEscalation();
      process.stdout.write(
        `${report("FORK SYNC ESCALATED", error.message, context, [
          escalation.detail,
          escalation.started
            ? "exit: 0, because the escalation thread owns the rebase; a failed run is retried about a minute later, and a retry rebuilds the scratch worktree under that thread"
            : "exit: 2, because no escalation thread started, so this run must stay visible as a failure",
        ])}\n`,
      );
      process.exitCode = escalation.started ? 0 : 2;
    } else {
      const detail = error instanceof Error ? error.message : String(error);
      process.stdout.write(`${report("FORK SYNC FAILED", `mechanical sync failed: ${detail}`, context)}\n`);
      process.exitCode = 1;
    }
  }
}
