import { randomUUID } from "node:crypto";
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

export function createMemoryStore(deps: StoreDeps = {}): InboxStore {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => randomUUID());

  const items: Item[] = [];
  const events: ChangelogEvent[] = [];
  let nextSeq = 1;

  const clone = <T>(value: T): T => structuredClone(value);

  function requireItem(id: string): Item {
    const item = items.find((candidate) => candidate.id === id);
    if (item === undefined) {
      throw new StoreError("not-found", `no item with id ${id}`);
    }
    return item;
  }

  function appendEvent(input: NewChangelogEvent): ChangelogEvent {
    const parsed = newChangelogEventSchema.parse(input);
    const event = changelogEventSchema.parse({
      ...parsed,
      id: newId(),
      seq: nextSeq++,
      at: now().toISOString(),
    });
    events.push(event);
    return event;
  }

  const store: InboxStore = {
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
      items.push(item);
      appendEvent({
        kind: "item-created",
        threadId: item.threadId,
        itemId: item.id,
        reason: itemCreatedReason(item),
      });
      return clone(item);
    },

    async getItem(id: string): Promise<Item | undefined> {
      const item = items.find((candidate) => candidate.id === id);
      return item === undefined ? undefined : clone(item);
    },

    async listItems(query: ItemQuery = {}): Promise<Item[]> {
      const { threadId, threadIds, kinds, status = "open" } =
        itemQuerySchema.parse(query);
      return items
        .filter((item) => (status === "all" ? true : item.status === status))
        .filter((item) => threadId === undefined || item.threadId === threadId)
        .filter(
          (item) =>
            threadIds === undefined || threadIds.includes(item.threadId),
        )
        .filter((item) => kinds === undefined || kinds.includes(item.kind))
        .map(clone);
    },

    async updateItem(id: string, patch: ItemPatch): Promise<Item> {
      const parsed = itemPatchSchema.parse(patch);
      const item = requireItem(id);
      const updated = itemSchema.parse({
        ...item,
        ...parsed,
        updatedAt: now().toISOString(),
      });
      items[items.indexOf(item)] = updated;
      return clone(updated);
    },

    async closeItem(id: string, closure: ItemClosureInput): Promise<Item> {
      const parsed = itemClosureInputSchema.parse(closure);
      const item = requireItem(id);
      if (item.status === "closed") return clone(item);
      const at = now().toISOString();
      const closed = itemSchema.parse({
        ...item,
        status: "closed",
        closedAt: at,
        updatedAt: at,
        closure: { ...parsed, at },
      });
      items[items.indexOf(item)] = closed;
      appendEvent({
        kind: "item-closed",
        threadId: item.threadId,
        itemId: item.id,
        reason: parsed.evidence ?? parsed.how,
      });
      return clone(closed);
    },

    async reopenItem(id: string, reason?: string): Promise<Item> {
      const item = requireItem(id);
      if (item.status === "open") return clone(item);
      const at = now().toISOString();
      const reopened = itemSchema.parse({
        ...item,
        status: "open",
        updatedAt: at,
        lastSeenAt: at,
        closedAt: undefined,
        closure: undefined,
      });
      items[items.indexOf(item)] = reopened;
      appendEvent({
        kind: "item-reopened",
        threadId: item.threadId,
        itemId: item.id,
        reason: reason ?? `reopened: ${item.text}`,
      });
      return clone(reopened);
    },

    async appendEvent(input: NewChangelogEvent): Promise<ChangelogEvent> {
      return clone(appendEvent(input));
    },

    async listEvents(query: ChangelogQuery = {}): Promise<ChangelogEvent[]> {
      const { threadId, kinds, limit } = changelogQuerySchema.parse(query);
      const found = events
        .filter(
          (event) => threadId === undefined || event.threadId === threadId,
        )
        .filter((event) => kinds === undefined || kinds.includes(event.kind))
        .sort((a, b) => b.seq - a.seq)
        .map(clone);
      return limit === undefined ? found : found.slice(0, limit);
    },
  };

  return store;
}
