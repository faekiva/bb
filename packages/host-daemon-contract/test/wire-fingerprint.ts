import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import * as z from "zod";
import * as contract from "../src/index.js";

export const FINGERPRINT_PATH = new URL(
  "../protocol-fingerprint.json",
  import.meta.url,
);

export interface RecordedFingerprint {
  protocolVersion: number;
  sha256: string;
  compatibleChanges: { sha256: string; reason: string }[];
}

function isSchema(value: unknown): value is z.ZodType {
  return typeof value === "object" && value !== null && "_zod" in value;
}

function collect(
  out: Record<string, unknown>,
  path: string,
  value: unknown,
  depth: number,
): void {
  if (isSchema(value)) {
    out[path] = z.toJSONSchema(value, {
      unrepresentable: "any",
      io: "input",
      cycles: "ref",
      reused: "inline",
    });
    return;
  }
  if (depth > 3) return;
  if (typeof value === "number") {
    out[path] = value;
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      collect(out, `${path}[${index}]`, item, depth + 1),
    );
    return;
  }
  if (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record).sort()) {
      collect(out, `${path}.${key}`, record[key], depth + 1);
    }
  }
}

export function wireSurface(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const exports = contract as Record<string, unknown>;
  for (const key of Object.keys(exports).sort()) {
    collect(out, key, exports[key], 0);
  }
  return out;
}

export function wireFingerprint(): string {
  return createHash("sha256")
    .update(JSON.stringify(upstreamWireSurface()))
    .digest("hex");
}

export function readRecordedFingerprint(): RecordedFingerprint {
  return JSON.parse(
    readFileSync(FINGERPRINT_PATH, "utf8"),
  ) as RecordedFingerprint;
}

export function writeRecordedFingerprint(record: RecordedFingerprint): void {
  writeFileSync(FINGERPRINT_PATH, `${JSON.stringify(record, null, 2)}\n`);
}

const FORK_PROTOCOL_OFFSET = 10_000;
const FORK_PROTOCOL_BUMPS = 1;
const FORK_WIRE_EXPORTS: readonly string[] = ["hostDaemonWorkspaceEnvironmentSchema"];
const FORK_WIRE_PROPERTIES: readonly string[] = ["workspaceEnvironment"];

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
