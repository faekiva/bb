# thread-inbox (bb plugin)

The board for everything bb threads are waiting on. This is a fork builtin: it
lives in `plugins/` as a workspace member, is registered in
`apps/server/src/services/plugins/builtin-registry.ts`, and ships inside
`@bb/bundled-plugins`. Design and acceptance criteria live in the plan that
introduced it, not here; this file is the map for whoever works in the package
next.

## Layout

| Path | Purpose |
|---|---|
| `server.ts` | The bb backend factory. Wires the store, settings, focus registry, model client, events, rpc, and the one-shot backfill; keep it wiring only. |
| `app.tsx` | The frontend entry. It registers the focus-reporting app-wide overlay (the backend has no focus event) and the Inbox nav panel with its sidebar and badge. |
| `src/rpc.ts` | The wire contract (`items_list`, `threads_list`, `changelog_list`, `focus_report`) and `toJson`, which drops unset optional fields because JSON has no `undefined`. |
| `src/channels.ts` | The one realtime channel name (`thread-inbox`), shared by the backend publish and the frontend subscription. |
| `src/read/inbox-threads.ts` | The read side of the pane: every open thread's id, display title and parent, plus which threads are shelved. |
| `src/focus.ts` | The per-window focus registry and its report schema: one in-memory entry per window, `null` when a window leaves. |
| `src/settings.ts` | The two extraction models as plugin settings (focused: `neuralwatt/nw-flash`, otherwise `neuralwatt/nw-flash-flex`), read fresh at call time. |
| `src/model/client.ts` | The real `ModelClient`: one hidden worker thread per extraction, archived and stopped in `finally`. |
| `src/extraction/extract.ts` | One idle: reply plus open items in, new items and closures out, unmentioned items carried over. |
| `src/extraction/prompt.ts` | The single prompt, where the six kinds, the closing rules and the blocking rule are stated once. |
| `src/extraction/schema.ts` | The lenient per-entry parse of the model's JSON; a kind outside the six is dropped and counted. |
| `src/lifecycle/idle.ts` | The `thread.idle` handler: guards (visible, not ours, not archived, non-empty reply) and per-thread serialization. |
| `src/lifecycle/archive.ts` | `thread.archived` closes every open item with `thread archived`; `thread.unarchived` reopens exactly those. |
| `src/lifecycle/backfill.ts` | The first-run backfill: every open thread's latest reply, bounded concurrency, one failure does not stop the rest. |
| `src/threads.ts` | The `ThreadSource` over `bb.sdk.threads` (paged open threads, latest reply). |
| `src/store/types.ts` | The one item + changelog shape, the `InboxStore` interface, and its zod schemas (also the rpc schemas). |
| `src/store/plugin-storage.ts` | The SQLite backend on `bb.storage`, its append-only `MIGRATIONS`, and `openPluginStorage(bb)`. |
| `src/store/kv.ts` | The only module that touches `bb.storage.kv`: the `backfill:v1` marker that makes the backfill run once. |
| `src/store/memory.ts` | The in-memory backend. |
| `src/surfaces/inbox-panel.tsx` | The nav panel: Inbox, Shelved and Changelog tabs, and the router from a panel subPath to a thread's own view. |
| `src/surfaces/thread-view.tsx` | One thread's view: its own items and every descendant's, nested by child. |
| `src/surfaces/inbox-sidebar.tsx` | The panel's sidebar: the thread tree of everything with open items, nested by child. |
| `src/ui/inbox-data.ts` | The pure grouping: by kind, by child (any depth), the shelved partition, subtree counts, the thread's one-line Status, and verification state labels. |
| `src/ui/use-inbox.ts` | The three reads behind one snapshot, the realtime refetch, and the navigation badge. |
| `src/ui/*` (rest) | Presentation only: `item-row`, `thread-groups`, `changelog-list`, `kinds` labels and icons, `events` labels and relative times, `route` subPath parsing, `types` derived from the rpc contract. |
| `test/store-contract.ts` | The shared contract suite; every backend runs it unchanged. |
| `test/server.test.ts` | The whole plugin through the bb plugin test harness: idles, focus, archive, install backfill, the thread read, and the realtime refresh. |
| `test/app.test.tsx` | The frontend harness: the focus-reporting overlay (connection loss, unmount), the pane's six kind groups across threads, Shelved placement, the Changelog feed, a thread's subtree view, and sidebar navigation. |
| `test/inbox-data.test.ts` | The pure grouping: cross-thread kinds, subtree nesting, shelved partition, subtree counts, status line, verification labels. |
| `test/inbox-fixtures.ts` | Item, thread and event fixtures shared by the frontend tests, kept schema-valid for the harness's rpc validation. |

## Surfaces

One nav panel, `thread-inbox` at path `inbox`, and it owns both views:

- **The pane** (`subPath: ""`) groups every open item from every open thread by
  kind — Asks, Offers, Your tasks, Finds, Status, PRs — and each row names its
  thread. Status is the thread's one-line state, so that group shows no count.
  Shelved and Changelog are its other two tabs: shelved is a thread state (its
  items leave the Inbox and land there, grouped by thread), and the Changelog is
  the event feed with each event's time, thread and reason.
- **A thread's view** (`subPath: "thread/<id>"`) shows that thread's own items
  plus every descendant's, nested by child however deep, with each group's
  Status line above it.
- **The sidebar** lists the thread tree that has open items in its subtree,
  nested by child, with subtree counts, and navigates the panel to a thread's
  view.

Shelved-ness is read from the changelog: the newest `thread-shelved` or
`thread-unshelved` event for a thread decides, so whoever shelves a thread only
has to append the event the store already knows. The backend publishes
`thread-inbox` on `bb.realtime` after an idle, an archive or an unarchive, so an
open pane refreshes without a reload.

## Rules this package holds itself to

- **One store interface.** Everything outside `src/store/plugin-storage.ts`
  talks to `InboxStore`; only that module may open the item database, and only
  `src/store/kv.ts` may touch plugin kv. `test/storage-boundary.test.ts` fails
  the suite if anything else reaches for either.
- **`MIGRATIONS` is append-only.** The array index is the migration id bb
  records. Never reorder or edit a shipped statement; push a new one.
- **Closing and reopening are recorded.** `closeItem` and `reopenItem` write
  their `item-closed` / `item-reopened` changelog event in the same
  transaction. Every other event (answers, children, archives, shelves, PRs) is
  appended by the caller.
- **Only the six kinds exist.** `ITEM_KINDS` is the whole set; the extraction
  schema drops anything else, and the prompt says so in the same words.
- **Extraction only closes what the reply shows.** A closure must name an open
  item of this thread and say `answered` or `handled`. An item the reply does
  not mention is carried over with `lastSeenAt` bumped and stays open however
  old it gets.
- **Only an Ask or a Your-task can block.** Every other kind is forced
  non-blocking before it reaches the store, whatever the model returned.
- **Outside resources are injected.** The model client, thread source, bb SDK,
  git, forges and the workflow-substrate store come in as parameters, so tests
  run against fakes — that is what lets the whole suite run on the in-memory
  backend.
- **The bundled backfill needs the service.** bb never runs `bb.onInstall` for
  a bundled plugin, so the factory registers the same backfill as a one-shot
  background service, guarded by the `backfill:v1` kv marker. `bb.onInstall` is
  kept for a copy installed outside the bundle.

## Commands

```sh
pnpm --filter bb-plugin-thread-inbox test
pnpm --filter bb-plugin-thread-inbox typecheck
pnpm --filter bb-plugin-thread-inbox lint
pnpm --filter bb-plugin-thread-inbox prepare:bundled
```
