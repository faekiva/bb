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

const PLUGIN_DATABASE = join(pluginRoot, "src", "store", "plugin-storage.ts");
const PLUGIN_KV = join(pluginRoot, "src", "store", "kv.ts");

function modulesReaching(pattern: RegExp, allowed: string): string[] {
  return pluginSources()
    .filter((path) => path !== allowed)
    .filter((path) => pattern.test(readFileSync(path, "utf8")))
    .map((path) => path.slice(pluginRoot.length));
}

describe("given every module that ships in the plugin", () => {
  it("then only the plugin-storage backend touches the item database", () => {
    expect(
      modulesReaching(/\bstorage\s*\.\s*(database|migrate)\b/u, PLUGIN_DATABASE),
    ).toEqual([]);
  });

  it("then only the kv marker module touches plugin kv storage", () => {
    expect(modulesReaching(/\bstorage\s*\.\s*kv\b/u, PLUGIN_KV)).toEqual([]);
  });
});
