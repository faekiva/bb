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
| `server.ts` | The bb backend factory. Wires the store and the read rpc; keep it wiring only. |
| `src/rpc.ts` | The wire contract (`items_list`, `changelog_list`) and `toJson`, which drops unset optional fields because JSON has no `undefined`. |
| `src/store/types.ts` | The one item + changelog shape, the `InboxStore` interface, and its zod schemas (also the rpc schemas). |
| `src/store/plugin-storage.ts` | The SQLite backend on `bb.storage`, its append-only `MIGRATIONS`, and `openPluginStorage(bb)`. |
| `src/store/memory.ts` | The in-memory backend. |
| `test/store-contract.ts` | The shared contract suite; every backend runs it unchanged. |
| `test/server.test.ts` | The factory through the bb plugin test harness (`createFakePluginHost`). |

## Rules this package holds itself to

- **One store interface.** Everything outside `src/store/plugin-storage.ts`
  talks to `InboxStore`; only that module may mention `bb.storage`.
  `test/storage-boundary.test.ts` fails the suite if anything else reaches for
  it.
- **`MIGRATIONS` is append-only.** The array index is the migration id bb
  records. Never reorder or edit a shipped statement; push a new one.
- **Closing and reopening are recorded.** `closeItem` and `reopenItem` write
  their `item-closed` / `item-reopened` changelog event in the same
  transaction. Every other event (answers, children, archives, shelves, PRs) is
  appended by the caller.
- **Outside resources are injected.** The model client, bb SDK, git, forges and
  the workflow-substrate store come in as parameters, so tests run against
  fakes — that is what lets the whole suite run on the in-memory backend.

## Commands

```sh
pnpm --filter bb-plugin-thread-inbox test
pnpm --filter bb-plugin-thread-inbox typecheck
pnpm --filter bb-plugin-thread-inbox lint
pnpm --filter bb-plugin-thread-inbox prepare:bundled
```
