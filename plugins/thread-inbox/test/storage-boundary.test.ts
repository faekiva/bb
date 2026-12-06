import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const pluginRoot = fileURLToPath(new URL("..", import.meta.url));

function pluginSources(): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return walk(path);
      return entry.name.endsWith(".ts") ? [path] : [];
    });
  return [...walk(join(pluginRoot, "src")), join(pluginRoot, "server.ts")];
}

const BACKEND = join(pluginRoot, "src", "store", "plugin-storage.ts");

describe("given every module that ships in the plugin", () => {
  it("then only the plugin-storage backend mentions bb storage", () => {
    const reaching = pluginSources()
      .filter((path) => path !== BACKEND)
      .filter((path) =>
        /\bstorage\s*\.\s*(kv|database|migrate)\b|\bbb\.storage\b/.test(
          readFileSync(path, "utf8"),
        ),
      )
      .map((path) => path.slice(pluginRoot.length));

    expect(reaching).toEqual([]);
  });
});
