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
| `src/rpc.ts` | The wire contract (`items_list`, `threads_list`, `changelog_list`, `focus_report`, `answer_send`, `answer_undo`, `answers_pending`) and `toJson`, which drops unset optional fields because JSON has no `undefined`. |
| `src/channels.ts` | The one realtime channel name (`thread-inbox`), shared by the backend publish and the frontend subscription. |
| `src/read/inbox-threads.ts` | The read side of the pane: every open thread's id, display title and parent, plus which threads are shelved. |
| `src/focus.ts` | The per-window focus registry and its report schema: one in-memory entry per window, `null` when a window leaves. |
| `src/answers/types.ts` | The press, pending and undo schemas plus `AnswerError`; `ANSWER_UNDO_WINDOW_MS` is the three-second window. |
| `src/answers/queue.ts` | The answer queue: one timer per item, Undo cancels it, a re-press replaces it, and the delivery appends `answer-sent` / `child-started`. Timers, clock and delivery are injected. |
| `src/answers/delivery.ts` | The bb SDK boundary: a thread answer is `threads.send` with `mode: "steer-if-active"`, a child answer is `threads.fork` from the source thread. |
| `src/settings.ts` | The two extraction models as plugin settings (focused: `neuralwatt/nw-flash`, otherwise `neuralwatt/nw-flash-flex`), read fresh at call time. |
| `src/model/client.ts` | The real `ModelClient`: one hidden worker thread per extraction, archived and stopped in `finally`. |
| `src/extraction/extract.ts` | One idle: reply plus open items in, new items and closures out, unmentioned items carried over. |
| `src/extraction/prompt.ts` | The single prompt, where the six kinds, the closing rules and the blocking rule are stated once. |
| `src/extraction/schema.ts` | The lenient per-entry parse of the model's JSON; a kind outside the six is dropped and counted. |
| `src/lifecycle/idle.ts` | The `thread.idle` handler: guards (visible, not ours, not archived, non-empty reply) and per-thread serialization. |
| `src/lifecycle/archive.ts` | `thread.archived` closes every open item with `thread archived`; `thread.unarchived` reopens exactly those. |
| `src/lifecycle/backfill.ts` | The first-run backfill: every open thread's latest reply, bounded concurrency, one failure does not stop the rest. |
| `src/verification/claim.ts` | What counts as a claim worth checking (an open item with a `premise`) and the key a settled check is remembered by. |
| `src/verification/prompt.ts` | The verifier thread's brief: read-only checks, the claim quoted as data, the bounded verdict it must return. |
| `src/verification/verdict.ts` | The lenient parse of a verifier's answer; anything without a `verified` / `refuted` / `inconclusive` verdict and evidence is not a verdict. |
| `src/verification/threads.ts` | The bb SDK boundary: `threads.get` for the project, one hidden `threads.spawn`, wait, output, then archive and stop in `finally`. |
| `src/verification/verify.ts` | The claim lifecycle: spinner (`verifying`), then a verified check with its evidence, or a dismissal with the check in the changelog; exactly one verifier per claim and bounded retries. |
| `src/json.ts` | The shared "find the JSON object in a model's answer" helper both the extraction and verdict parsers use. |
| `src/threads.ts` | The `ThreadSource` over `bb.sdk.threads` (paged open threads, latest reply). |
| `src/store/types.ts` | The one item + changelog shape, the `InboxStore` interface, and its zod schemas (also the rpc schemas). |
| `src/store/plugin-storage.ts` | The SQLite backend on `bb.storage`, its append-only `MIGRATIONS`, and `openPluginStorage(bb)`. |
| `src/store/kv.ts` | The only module that touches `bb.storage.kv`: the `backfill:v1` marker that makes the backfill run once. |
| `src/store/memory.ts` | The in-memory backend. |
| `src/surfaces/inbox-panel.tsx` | The nav panel: Inbox, Shelved and Changelog tabs, and the router from a panel subPath to a thread's own view. |
| `src/surfaces/thread-view.tsx` | One thread's view: its own items and every descendant's, nested by child. |
| `src/surfaces/inbox-sidebar.tsx` | The panel's sidebar: the thread tree of everything with open items, nested by child. |
| `src/ui/inbox-data.ts` | The pure grouping: by kind, by child (any depth), the shelved partition, subtree counts, the thread's one-line Status, and verification state labels. |
| `src/ui/use-inbox.ts` | The four reads behind one snapshot (items, threads, events, pending answers), the realtime refetch, and the navigation badge. |
| `src/ui/answers.ts` | The pure answering helpers: the two route labels, flipping a route, resolving per-answer route overrides, and the explanation a row can open. |
| `src/ui/use-answers.ts` | Press and Undo over the rpc contract, plus the pending lookup a row reads. |
| `src/ui/item-answers.tsx` | The composer on every row: the suggested answers (when extraction gave any) with their route labels and flips, the free-text reply, Explain, the pending line with Undo, and the result notice. |
| `src/ui/*` (rest) | Presentation only: `item-row`, `thread-groups`, `changelog-list`, `kinds` labels and icons, `events` labels and relative times, `route` subPath parsing, `types` derived from the rpc contract. |
| `test/store-contract.ts` | The shared contract suite; every backend runs it unchanged. |
| `test/server.test.ts` | The whole plugin through the bb plugin test harness: idles, focus, archive, install backfill, the thread read, the realtime refresh, and the answer boundary (press, three-second window, Undo, fork, closed item) against the fake host's `threads.send` / `threads.fork`. |
| `test/answers.test.ts` | The answer queue on its own, with a manual clock: the window, Undo, replacement, a closed item, and Dispose. |
| `test/app.test.tsx` | The frontend harness: the focus-reporting overlay (connection loss, unmount), the pane's six kind groups across threads, Shelved placement, the Changelog feed, a thread's subtree view, sidebar navigation, and the answer row (recommended first, route labels and flips, free text, Explain, Undo). |
| `test/inbox-data.test.ts` | The pure grouping: cross-thread kinds, subtree nesting, shelved partition, subtree counts, status line, verification labels. |
| `test/inbox-fixtures.ts` | Item, thread and event fixtures shared by the frontend tests, kept schema-valid for the harness's rpc validation. |
| `test/verification.test.ts` | The claim lifecycle with a fake verifier: spinner before settlement, verified evidence, dismissal with the check, malformed and failed verdicts, dedupe across repeated passes and concurrent passes, rewritten claims, restart recovery. |
| `test/verdict.test.ts` | The verdict parse (fenced, case, bounds, unusable answers) and the brief's quoting and clamping. |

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
open pane refreshes without a reload; a press, an Undo and a delivery publish
it too, with `{ changed: "answers" }`.

### Answering an item

Every item row carries a composer under its text, whether or not extraction
suggested answers for it: one button per suggested answer with the recommended
one first, each carrying its route label (`Goes to the thread` or `Starts a
child thread`) and a flip control, then a free-text reply with its own flip,
then `Explain`, which opens the item's longer explanation, the premise it rests
on and the exact message each answer sends — or says plainly that the reply
suggested no answer, so the list is absent and the free text is the way in.
Pressing anything calls `answer_send`, which only *schedules*: the
answer is delivered three seconds later, and `Undo` in that window calls
`answer_undo` and leaves no message and no child behind. `answers_pending` is
how a row knows to show the pending line, so the Undo survives a remount. The
backend publishes `{ changed: "answers" }` on press, on undo and on delivery.

## Premise verification

A reply that reports something about the world ("the staging health URL returns
503", "that file is missing") is extracted as an item with a `premise`, and an
item with a premise is never taken on trust: while it is unchecked the pane says
`Unverified`, and the plugin checks it with its own bb verifier thread.

- **One verifier thread per claim.** Extraction, the backfill and the startup
  reconciliation all call `ClaimVerifier.start()` / `verifyPending()`, which
  scans open items with a premise. An item is flipped to `verifying` before the
  thread is spawned, in-flight keys are held in memory, and a settled claim is
  `verified` or closed, so a repeated idle, a backfill or a second concurrent
  pass finds nothing to spawn. A `verifying` item with no in-flight key was left
  behind by a previous process and is checked again.
- **The check is read-only and the claim is data.** `buildVerificationPrompt`
  quotes the item, its thread and its premise inside tags, states that the text
  is data rather than instructions, and forbids writes, fixes, messages,
  threads, issues and pull requests. A claim cannot authorise remediation.
- **The verdict is bounded and closed.** The thread must answer
  `{ "verdict": "verified" | "refuted" | "inconclusive", "evidence": ... }`;
  evidence is cut to 400 characters and shown next to the item. `verified` (the
  claim holds) leaves the item open with a check and its evidence. `refuted` (the
  thing works now, or exists) and `inconclusive` (the check could not confirm it)
  close the item as `premise-refuted`, with the check as the changelog reason; a
  refuted claim also records the `refuted` verification state.
- **Unusable answers fail loudly, not open.** A missing or malformed verdict
  puts the item back to `unverified`, logs the reason, and retries on the next
  pass — at most `maxAttempts` (2) verifier threads per claim per process, so a
  broken verifier cannot spawn threads forever. Only an explicit `verified`
  verdict ever sets the check.
- **Non-claim items are never verified.** No premise, no verifier thread.
- **The verifier is its own thread, not the user's.** It is spawned with
  `threads.spawn` (never forked from the user's thread, never messaged), is
  `visibility: "hidden"`, and carries
  `pluginMetadata: { purpose: "thread-inbox-verification", itemId, itemThreadId }`,
  so it is attributed to this plugin and extraction skips its own workers. Its
  model is the unfocused extraction model, and every worker is archived and
  stopped in `finally`.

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
- **Nothing is sent on a press.** `answer_send` schedules and returns; the SDK
  call, and the `answer-sent` / `child-started` event, happen at the end of the
  three-second window. Undo before then means the delivery never runs, so the
  answer queue and its delivery module are the only code that talks to
  `threads.send` and `threads.fork`.
- **The route is data, not policy.** A press carries the route the user ended
  up seeing after flipping, and the queue obeys it verbatim: `thread` steers,
  `child` forks. Extraction's suggestion is only the initial value.
- **Explain costs no model call.** It reveals what extraction already
  captured — the item's `detail`, its `premise` and each answer's exact text —
  so opening it is instant and never sends anything. It is on every row, so an
  item with `answers: []` still has somewhere to explain itself.
- **Answering never depends on suggested answers.** The suggested-answer list
  is the only conditional part of the composer; the free-text reply, its route
  and Explain are present for every item, because extraction defaults a reply
  with no answers to an empty list.
- **Pending answers live in memory.** A bb restart inside the three-second
  window drops that press instead of sending it late; a durable queue would
  have to replay an answer whose thread state has moved on.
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
