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
| `app.tsx` | The frontend entry. It registers one app-wide overlay whose only job is reporting which thread each connected window shows, because the backend has no focus event. |
| `src/rpc.ts` | The wire contract (`items_list`, `changelog_list`, `focus_report`) and `toJson`, which drops unset optional fields because JSON has no `undefined`. |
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
| `test/store-contract.ts` | The shared contract suite; every backend runs it unchanged. |
| `test/server.test.ts` | The whole plugin through the bb plugin test harness: idles, focus, archive, install backfill. |
| `test/app.test.tsx` | The focus-reporting overlay through the frontend harness, including connection loss and unmount. |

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
