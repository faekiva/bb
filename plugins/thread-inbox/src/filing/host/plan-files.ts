import { join } from "node:path";

export interface FilingFs {
  exists(path: string): Promise<boolean>;
  isDirectory(path: string): Promise<boolean>;
  readdir(path: string): Promise<string[]>;
  readFile(path: string): Promise<string>;
}

export interface SubstrateCheckout {
  readonly root: string;
  readonly plans: readonly { slug: string; nodes: readonly string[] }[];
}

const PLANS_DIR = join(".agents", "plans");
const SUBSTRATE_SCRIPT = join(
  "apps",
  "workflow-substrate",
  "scripts",
  "substrate-dsn",
);

export const substrateScriptPath = (root: string): string =>
  join(root, SUBSTRATE_SCRIPT);

export async function findSubstrateRoot(
  fs: FilingFs,
  start: string,
): Promise<string | null> {
  let dir = start;
  for (;;) {
    if (await fs.isDirectory(join(dir, PLANS_DIR))) {
      if (await fs.exists(substrateScriptPath(dir))) return dir;
    }
    const parent = dir.replace(/\/+$/u, "").replace(/\/[^/]+$/u, "");
    if (parent === "" || parent === dir) return null;
    dir = parent;
  }
}

export async function readPlans(
  fs: FilingFs,
  root: string,
): Promise<{ slug: string; nodes: string[] }[]> {
  const dir = join(root, PLANS_DIR);
  const entries = await fs.readdir(dir).catch(() => [] as string[]);
  const plans: { slug: string; nodes: string[] }[] = [];
  for (const entry of [...entries].sort()) {
    if (!entry.endsWith(".md")) continue;
    const slug = entry.slice(0, -".md".length);
    if (slug === "") continue;
    if (!(await fs.isDirectory(join(dir, slug, "nodes")))) continue;
    const nodes = (await fs.readdir(join(dir, slug, "nodes")).catch(() => []))
      .filter((node) => node.endsWith(".md"))
      .map((node) => node.slice(0, -".md".length))
      .filter((node) => node !== "")
      .sort();
    if (nodes.length === 0) continue;
    plans.push({ slug, nodes });
  }
  return plans;
}

export async function inspectSubstrate(
  fs: FilingFs,
  start: string,
): Promise<SubstrateCheckout | null> {
  const root = await findSubstrateRoot(fs, start);
  if (root === null) return null;
  return { root, plans: await readPlans(fs, root) };
}
