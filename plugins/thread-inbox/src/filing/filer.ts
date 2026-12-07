import { errorMessage } from "../errors.js";
import type { InboxStore, Item } from "../store/types.js";
import type { FilingHost } from "./host-client.js";
import { destinationFor } from "./resolve.js";
import { filedMessage, findTitle, issueBody } from "./text.js";
import {
  type FileableDestination,
  type FiledFind,
  type FiledReference,
  type FileFindInput,
  FilingError,
  type FindDestinationEntry,
  type FindDestinationsQuery,
} from "./types.js";
import type { WorldLookup, WorldSource } from "./world.js";

export interface ThreadTitles {
  title(threadId: string): Promise<string>;
}

export interface FindFilerDeps {
  store: Pick<
    InboxStore,
    "listItems" | "getItem" | "appendEvent" | "closeItem"
  >;
  host: Pick<
    FilingHost,
    "createPlanTask" | "createStoreTask" | "createIssue"
  >;
  worlds: WorldSource;
  threads: ThreadTitles;
  settings: { get(): Promise<{ filingActor: string }> };
  log?: { warn(message: string): void };
  now?: () => Date;
  changed?: () => void;
}

export interface FindFiler {
  destinations(query?: FindDestinationsQuery): Promise<FindDestinationEntry[]>;
  file(input: FileFindInput): Promise<FiledFind>;
}

function requireOpenFind(item: Item | undefined): Item {
  if (item === undefined) {
    throw new FilingError("item-missing", "there is no such item");
  }
  if (item.kind !== "find") {
    throw new FilingError("not-a-find", "only a Find can be filed");
  }
  if (item.status === "closed") {
    throw new FilingError("item-closed", "this Find is already closed");
  }
  return item;
}

interface FileOnceArgs {
  readonly destination: FileableDestination;
  readonly item: Item;
  readonly title: string;
  readonly actor: string;
}

export function createFindFiler(deps: FindFilerDeps): FindFiler {
  const now = deps.now ?? (() => new Date());

  const fileOnce = async ({
    destination,
    item,
    title,
    actor,
  }: FileOnceArgs): Promise<FiledReference> => {
    switch (destination.kind) {
      case "plan": {
        const { taskId } = await deps.host.createPlanTask({
          hostId: destination.hostId,
          root: destination.root,
          plan: destination.plan,
          node: destination.node,
          title,
          actor,
        });
        return { kind: "task", taskId };
      }
      case "no-plan": {
        const { taskId } = await deps.host.createStoreTask({
          hostId: destination.hostId,
          root: destination.root,
          title,
          actor,
        });
        return { kind: "task", taskId };
      }
      case "forge": {
        const { url } = await deps.host.createIssue({
          hostId: destination.hostId,
          path: destination.path,
          forge: destination.forge,
          host: destination.host,
          repo: destination.repo,
          title,
          body: issueBody(item, {
            id: item.threadId,
            title: await deps.threads.title(item.threadId),
          }),
        });
        return { kind: "issue", url };
      }
    }
  };

  return {
    async destinations(query = {}) {
      const items = await deps.store.listItems({
        status: "open",
        kinds: ["find"],
        ...(query.threadId === undefined ? {} : { threadId: query.threadId }),
      });
      const worlds = new Map<string, WorldLookup>();
      for (const item of items) {
        if (worlds.has(item.threadId)) continue;
        worlds.set(item.threadId, await deps.worlds.worldFor(item.threadId));
      }
      return items.map((item) => {
        const lookup = worlds.get(item.threadId);
        return {
          itemId: item.id,
          threadId: item.threadId,
          destination: destinationFor(
            item,
            lookup?.world ?? null,
            lookup?.reason ?? undefined,
          ),
        };
      });
    },

    async file(input) {
      const item = requireOpenFind(await deps.store.getItem(input.itemId));
      const { destination } = input;
      if (destination.kind === "unavailable") {
        throw new FilingError("no-destination", destination.reason);
      }
      const { filingActor } = await deps.settings.get();
      const title = findTitle(item);
      let reference: FiledReference;
      try {
        reference = await fileOnce({
          destination,
          item,
          title,
          actor: filingActor,
        });
      } catch (error: unknown) {
        const message = errorMessage(error);
        deps.log?.warn(
          `thread-inbox could not file ${item.id} in ${destination.label}: ${message}`,
        );
        throw new FilingError(
          "filing-failed",
          `nothing was filed: ${message}`,
        );
      }
      const filed: FiledFind = {
        destination,
        reference,
        filedAt: now().toISOString(),
      };
      const reason = filedMessage(filed);
      try {
        await deps.store.appendEvent({
          kind: "find-filed",
          threadId: item.threadId,
          itemId: item.id,
          reason,
        });
        await deps.store.closeItem(item.id, {
          how: "handled",
          evidence: reason,
        });
      } catch (error: unknown) {
        const message = errorMessage(error);
        deps.log?.warn(
          `thread-inbox filed ${item.id} in ${destination.label} but could not record it: ${message}`,
        );
        throw new FilingError(
          "filing-failed",
          `${reason}, but recording it failed: ${message}`,
        );
      }
      deps.changed?.();
      return filed;
    },
  };
}
