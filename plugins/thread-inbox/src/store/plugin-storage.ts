import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  type ChangelogEvent,
  type ChangelogQuery,
  changelogEventSchema,
  changelogQuerySchema,
  type InboxStore,
  type Item,
  type ItemClosureInput,
  itemClosureInputSchema,
  itemCreatedReason,
  type ItemPatch,
  itemPatchSchema,
  type ItemQuery,
  itemQuerySchema,
  itemSchema,
  type NewChangelogEvent,
  newChangelogEventSchema,
  type NewItem,
  newItemSchema,
  type StoreDeps,
  StoreError,
} from "./types.js";

export interface PluginStatement {
  run(...params: unknown[]): {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface PluginDatabase {
  prepare(sql: string): PluginStatement;
  exec(sql: string): unknown;
}

export const MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS items (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    thread_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    detail TEXT,
    answers TEXT NOT NULL,
    blocking INTEGER NOT NULL,
    premise TEXT,
    verification TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    closed_at TEXT,
    closure TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS items_thread ON items (thread_id, status)`,
  `CREATE TABLE IF NOT EXISTS changelog (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    at TEXT NOT NULL,
    kind TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    item_id TEXT,
    reason TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS changelog_thread ON changelog (thread_id, seq)`,
  `ALTER TABLE items ADD COLUMN verification_evidence TEXT`,
  `ALTER TABLE items ADD COLUMN pull_request TEXT`,
  `ALTER TABLE items ADD COLUMN notify_pending INTEGER`,
  `ALTER TABLE items ADD COLUMN picker TEXT`,
];

interface ItemRow {
  id: string;
  thread_id: string;
  kind: string;
  text: string;
  detail: string | null;
  answers: string;
  blocking: number;
  premise: string | null;
  pull_request: string | null;
  picker: string | null;
  verification: string;
  verification_evidence: string | null;
  notify_pending: number | null;
  status: string;
  created_at: string;
  updated_at: string;
  last_seen_at: string;
  closed_at: string | null;
  closure: string | null;
}

interface ChangelogRow {
  seq: number | bigint;
  id: string;
  at: string;
  kind: string;
  thread_id: string;
  item_id: string | null;
  reason: string;
}

const ITEM_COLUMN_NAMES = [
  "id",
  "thread_id",
  "kind",
  "text",
  "detail",
  "answers",
  "blocking",
  "premise",
  "pull_request",
  "picker",
  "verification",
  "verification_evidence",
  "notify_pending",
  "status",
  "created_at",
  "updated_at",
  "last_seen_at",
  "closed_at",
  "closure",
] as const;

const ITEM_COLUMNS = ITEM_COLUMN_NAMES.join(", ");

const INSERT_ITEM = `INSERT INTO items (${ITEM_COLUMNS}) VALUES (${ITEM_COLUMN_NAMES
  .map(() => "?")
  .join(", ")})`;

const UPDATE_ITEM = `UPDATE items SET ${ITEM_COLUMN_NAMES.slice(1)
  .map((column) => `${column} = ?`)
  .join(", ")} WHERE id = ?`;

function rowToItem(row: ItemRow): Item {
  return itemSchema.parse({
    id: row.id,
    threadId: row.thread_id,
    kind: row.kind,
    text: row.text,
    detail: row.detail ?? undefined,
    answers: JSON.parse(row.answers) as unknown,
    blocking: row.blocking !== 0,
    premise: row.premise ?? undefined,
    pullRequest:
      row.pull_request === null ? undefined : JSON.parse(row.pull_request),
    picker: row.picker === null ? undefined : JSON.parse(row.picker),
    verification: row.verification,
    verificationEvidence: row.verification_evidence ?? undefined,
    notifyPending:
      row.notify_pending === null ? undefined : row.notify_pending !== 0,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSeenAt: row.last_seen_at,
    closedAt: row.closed_at ?? undefined,
    closure: row.closure === null ? undefined : JSON.parse(row.closure),
  });
}

function itemParams(item: Item): unknown[] {
  return [
    item.id,
    item.threadId,
    item.kind,
    item.text,
    item.detail ?? null,
    JSON.stringify(item.answers),
    item.blocking ? 1 : 0,
    item.premise ?? null,
    item.pullRequest === undefined ? null : JSON.stringify(item.pullRequest),
    item.picker === undefined ? null : JSON.stringify(item.picker),
    item.verification,
    item.verificationEvidence ?? null,
    item.notifyPending ? 1 : 0,
    item.status,
    item.createdAt,
    item.updatedAt,
    item.lastSeenAt,
    item.closedAt ?? null,
    item.closure === undefined ? null : JSON.stringify(item.closure),
  ];
}

function rowToEvent(row: ChangelogRow): ChangelogEvent {
  return changelogEventSchema.parse({
    id: row.id,
    seq: Number(row.seq),
    at: row.at,
    kind: row.kind,
    threadId: row.thread_id,
    itemId: row.item_id ?? undefined,
    reason: row.reason,
  });
}

export interface PluginStorageOptions extends StoreDeps {
  db: PluginDatabase;
}

export function createPluginStorageStore(
  options: PluginStorageOptions,
): InboxStore {
  const { db } = options;
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? (() => randomUUID());

  function itemById(id: string): Item | undefined {
    const row = db
      .prepare(`SELECT ${ITEM_COLUMNS} FROM items WHERE id = ?`)
      .get(id) as ItemRow | undefined;
    return row === undefined ? undefined : rowToItem(row);
  }

  function requireItem(id: string): Item {
    const item = itemById(id);
    if (item === undefined) {
      throw new StoreError("not-found", `no item with id ${id}`);
    }
    return item;
  }

  function insertEvent(input: NewChangelogEvent): ChangelogEvent {
    const parsed = newChangelogEventSchema.parse(input);
    const result = db
      .prepare(
        `INSERT INTO changelog (id, at, kind, thread_id, item_id, reason)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        newId(),
        now().toISOString(),
        parsed.kind,
        parsed.threadId,
        parsed.itemId ?? null,
        parsed.reason,
      );
    const row = db
      .prepare(`SELECT * FROM changelog WHERE seq = ?`)
      .get(result.lastInsertRowid) as ChangelogRow;
    return rowToEvent(row);
  }

  function inTransaction<T>(work: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const value = work();
      db.exec("COMMIT");
      return value;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  return {
    async createItem(input: NewItem): Promise<Item> {
      const parsed = newItemSchema.parse(input);
      const at = now().toISOString();
      const item = itemSchema.parse({
        ...parsed,
        id: newId(),
        verification: "unverified",
        status: "open",
        createdAt: at,
        updatedAt: at,
        lastSeenAt: at,
      });
      return inTransaction(() => {
        db.prepare(INSERT_ITEM).run(...itemParams(item));
        insertEvent({
          kind: "item-created",
          threadId: item.threadId,
          itemId: item.id,
          reason: itemCreatedReason(item),
        });
        return item;
      });
    },

    async getItem(id: string): Promise<Item | undefined> {
      return itemById(id);
    },

    async listItems(query: ItemQuery = {}): Promise<Item[]> {
      const { threadId, threadIds, kinds, status = "open" } =
        itemQuerySchema.parse(query);
      const where: string[] = [];
      const params: unknown[] = [];
      if (status !== "all") {
        where.push("status = ?");
        params.push(status);
      }
      if (threadId !== undefined) {
        where.push("thread_id = ?");
        params.push(threadId);
      }
      if (threadIds !== undefined) {
        if (threadIds.length === 0) return [];
        where.push(`thread_id IN (${threadIds.map(() => "?").join(", ")})`);
        params.push(...threadIds);
      }
      if (kinds !== undefined) {
        if (kinds.length === 0) return [];
        where.push(`kind IN (${kinds.map(() => "?").join(", ")})`);
        params.push(...kinds);
      }
      const sql = `SELECT ${ITEM_COLUMNS} FROM items${
        where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`
      } ORDER BY seq ASC`;
      const rows = db.prepare(sql).all(...params) as ItemRow[];
      return rows.map(rowToItem);
    },

    async updateItem(id: string, patch: ItemPatch): Promise<Item> {
      const parsed = itemPatchSchema.parse(patch);
      const current = requireItem(id);
      const updated = itemSchema.parse({
        ...current,
        ...parsed,
        updatedAt: now().toISOString(),
      });
      db.prepare(UPDATE_ITEM).run(...itemParams(updated).slice(1), id);
      return updated;
    },

    async closeItem(id: string, closure: ItemClosureInput): Promise<Item> {
      const parsed = itemClosureInputSchema.parse(closure);
      const item = requireItem(id);
      if (item.status === "closed") return item;
      const at = now().toISOString();
      const closed = itemSchema.parse({
        ...item,
        status: "closed",
        closedAt: at,
        updatedAt: at,
        closure: { ...parsed, at },
      });
      return inTransaction(() => {
        db.prepare(UPDATE_ITEM).run(...itemParams(closed).slice(1), id);
        insertEvent({
          kind: "item-closed",
          threadId: item.threadId,
          itemId: item.id,
          reason: parsed.evidence ?? parsed.how,
        });
        return closed;
      });
    },

    async reopenItem(id: string, reason?: string): Promise<Item> {
      const item = requireItem(id);
      if (item.status === "open") return item;
      const at = now().toISOString();
      const reopened = itemSchema.parse({
        ...item,
        status: "open",
        updatedAt: at,
        lastSeenAt: at,
        closedAt: undefined,
        closure: undefined,
      });
      return inTransaction(() => {
        db.prepare(UPDATE_ITEM).run(...itemParams(reopened).slice(1), id);
        insertEvent({
          kind: "item-reopened",
          threadId: item.threadId,
          itemId: item.id,
          reason: reason ?? `reopened: ${item.text}`,
        });
        return reopened;
      });
    },

    async appendEvent(input: NewChangelogEvent): Promise<ChangelogEvent> {
      return insertEvent(input);
    },

    async listEvents(query: ChangelogQuery = {}): Promise<ChangelogEvent[]> {
      const { threadId, kinds, limit } = changelogQuerySchema.parse(query);
      const where: string[] = [];
      const params: unknown[] = [];
      if (threadId !== undefined) {
        where.push("thread_id = ?");
        params.push(threadId);
      }
      if (kinds !== undefined) {
        if (kinds.length === 0) return [];
        where.push(`kind IN (${kinds.map(() => "?").join(", ")})`);
        params.push(...kinds);
      }
      const sql = `SELECT * FROM changelog${
        where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`
      } ORDER BY seq DESC${limit === undefined ? "" : " LIMIT ?"}`;
      const rows = db
        .prepare(sql)
        .all(...(limit === undefined ? params : [...params, limit])) as
        ChangelogRow[];
      return rows.map(rowToEvent);
    },
  };
}

export function applyMigrations(db: PluginDatabase): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const statement of MIGRATIONS) db.exec(statement);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function openPluginStorage(
  bb: Pick<BbPluginApi, "storage">,
  deps: StoreDeps = {},
): InboxStore {
  const db = bb.storage.database();
  bb.storage.migrate(db, [...MIGRATIONS]);
  return createPluginStorageStore({
    db: db as unknown as PluginDatabase,
    ...deps,
  });
}
