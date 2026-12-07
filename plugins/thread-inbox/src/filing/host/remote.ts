import type { Forge } from "../types.js";

export interface ParsedRemote {
  readonly host: string;
  readonly repo: string;
}

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const REPO_SEGMENTS = 2;

export function parseRemoteUrl(url: string): ParsedRemote | null {
  const trimmed = url.trim().replace(/\.git$/u, "");
  const https = /^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+)$/u.exec(trimmed);
  if (https !== null) {
    const host = https[1];
    const repo = https[2];
    if (host !== undefined && repo !== undefined) return { host, repo };
  }
  const scp = /^[\w.-]+@([\w.-]+):(.+)$/u.exec(trimmed);
  if (scp !== null) {
    const host = scp[1];
    const repo = scp[2];
    if (host !== undefined && repo !== undefined) return { host, repo };
  }
  return null;
}

export function safeRepoPath(repo: string): string | null {
  const segments = repo.split("/");
  if (segments.length !== REPO_SEGMENTS) return null;
  for (const segment of segments) {
    if (!SEGMENT.test(segment)) return null;
  }
  return segments.join("/");
}

export function safeHost(host: string): string | null {
  if (host === "" || host === "." || host === "..") return null;
  if (/[/\\?#%@"'\s]/u.test(host)) return null;
  if (host.startsWith(".") || host.endsWith(".")) return null;
  return host;
}

export function remoteProblem(remote: ParsedRemote): string | null {
  const host = safeHost(remote.host);
  if (host === null) {
    return `the repository's origin remote names an unusable forge host (${remote.host})`;
  }
  if (safeRepoPath(remote.repo) === null) {
    return `the repository's origin remote names an unusable repository path (${remote.repo}); filing needs exactly owner/repo`;
  }
  return null;
}

export function forgeOf(host: string): Forge {
  return host === "github.com" || host.endsWith(".github.com")
    ? "github"
    : "forgejo";
}
