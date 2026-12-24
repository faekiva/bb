import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { GraphLink } from "./graph.js";
import { graphLinkSchema } from "./rpc.js";

const MIGRATIONS = [
  `CREATE TABLE read_prompts (id TEXT PRIMARY KEY) WITHOUT ROWID`,
  `CREATE TABLE prompt_links (
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    PRIMARY KEY (from_id, to_id, kind)
  ) WITHOUT ROWID`,
  `CREATE TABLE history_reads (completed_at INTEGER NOT NULL)`,
];

export interface ReadPrompt {
  id: string;
  links: readonly GraphLink[];
}

export type LinkStore = ReturnType<typeof createLinkStore>;

export function createLinkStore(storage: BbPluginApi["storage"]) {
  const db = storage.database();
  storage.migrate(db, MIGRATIONS);
  const insertPrompt = db.prepare(
    "INSERT OR IGNORE INTO read_prompts (id) VALUES (?)",
  );
  const insertLink = db.prepare(
    "INSERT OR IGNORE INTO prompt_links (from_id, to_id, kind) VALUES (?, ?, ?)",
  );
  const selectPrompt = db.prepare("SELECT 1 FROM read_prompts WHERE id = ?");
  const selectLinks = db.prepare(
    'SELECT from_id AS "from", to_id AS "to", kind FROM prompt_links',
  );
  const selectCompleted = db.prepare("SELECT 1 FROM history_reads LIMIT 1");
  const insertCompleted = db.prepare(
    "INSERT INTO history_reads (completed_at) VALUES (?)",
  );

  return {
    save: db.transaction((prompts: readonly ReadPrompt[]) => {
      for (const { id, links } of prompts) {
        if (insertPrompt.run(id).changes === 0) continue;
        for (const { from, to, kind } of links) insertLink.run(from, to, kind);
      }
    }),
    hasRead: (id: string): boolean => selectPrompt.get(id) !== undefined,
    links: (): GraphLink[] => graphLinkSchema.array().parse(selectLinks.all()),
    isComplete: (): boolean => selectCompleted.get() !== undefined,
    markComplete(): void {
      insertCompleted.run(Date.now());
    },
  };
}
