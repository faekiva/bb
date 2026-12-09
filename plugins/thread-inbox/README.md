# thread-inbox (bb plugin)

The board for everything bb threads are waiting on. This is a fork builtin: it
lives in `plugins/` as a workspace member, is registered in
`apps/server/src/services/plugins/builtin-registry.ts`, and ships inside
`@bb/bundled-plugins`. Design and acceptance criteria live in the plan that
introduced it, not here; this file is the map for whoever works in the package
next.

## Layout

| Path                            | Purpose                                                                                                                                                                                                                                                                                |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server.ts`                     | The bb backend factory. Wires the store, settings, focus registry, model client, events, rpc, and the one-shot backfill; keep it wiring only.                                                                                                                                          |
| `app.tsx`                       | The frontend entry. It registers the focus-reporting app-wide overlay (the backend has no focus event) and the Inbox nav panel with its sidebar and badge.                                                                                                                             |
| `src/rpc.ts`                    | The wire contract (`items_list`, `threads_list`, `changelog_list`, `focus_report`, `answer_send`, `answer_undo`, `answers_pending`, `find_destinations`, `find_file`, `prs_list`, `pr_action`, `sweep_state`, `thread_press`) and `toJson`, which drops unset optional fields because JSON has no `undefined`.        |
| `src/channels.ts`               | The one realtime channel name (`thread-inbox`), shared by the backend publish and the frontend subscription.                                                                                                                                                                           |
| `src/read/inbox-threads.ts`     | The read side of the pane: every open thread's id, display title and parent, plus which threads are shelved.                                                                                                                                                                           |
| `src/focus.ts`                  | The per-window focus registry and its report schema: one in-memory entry per window, `null` when a window leaves.                                                                                                                                                                      |
| `src/answers/types.ts`          | The press, pending and undo schemas plus `AnswerError`; `ANSWER_UNDO_WINDOW_MS` is the three-second window.                                                                                                                                                                            |
| `src/answers/queue.ts`          | The answer queue: one timer per item, Undo cancels it, a re-press replaces it, and the delivery appends `answer-sent` / `child-started`. Timers, clock and delivery are injected.                                                                                                      |
| `src/answers/delivery.ts`       | The bb SDK boundary: a thread answer is `threads.send` with `mode: "steer-if-active"`, a child answer is `threads.fork` from the source thread.                                                                                                                                        |
| `src/settings.ts`               | The two extraction models, the workflow-substrate checkout and the filing actor as plugin settings (focused: `neuralwatt/nw-flash`, otherwise `neuralwatt/nw-flash-flex`), read fresh at call time.                                                                                    |
| `src/model/client.ts`           | The real `ModelClient`: one hidden worker thread per extraction, archived and stopped in `finally`.                                                                                                                                                                                    |
| `src/extraction/extract.ts`     | One idle: reply plus open items in, new items and closures out, unmentioned items carried over; a thread's one Status is rewritten in place, and a restatement of a recently closed item is not a new card.                                                                         |
| `src/extraction/prompt.ts`      | The single prompt, where the six kinds, the closing rules and the blocking rule are stated once.                                                                                                                                                                                       |
| `src/extraction/recent.ts`      | The bounded "recently closed" set (a day, twenty items) the prompt shows and the reconciliation refuses to restate; an explicit id reopens through `reopenItem`, and an item carrying a `picker` is never in the set, so a dismissed card cannot be revived with its dead interaction.                                                        |
| `src/extraction/schema.ts`      | The lenient per-entry parse of the model's JSON; a kind outside the six is dropped and counted.                                                                                                                                                                                        |
| `src/lifecycle/idle.ts`         | The `thread.idle` handler: guards (visible, not ours, not archived), the picker sync that runs with or without a reply, extraction when there is one, per-thread serialization through the shared queue, and no push for a thread that turned out archived.                                                                                                    |
| `src/lifecycle/queue.ts`        | The per-thread queue the idle handler and the archive handlers share, so an archive's closure always runs after the work already in flight for that thread.                                                                                                                                                                            |
| `src/lifecycle/archive.ts`      | `thread.archived` closes every open item with `thread archived`; `thread.unarchived` reopens exactly those. `closeOpenItems` is the same closure the picker sync applies when its own pass finds the thread archived, and `ArchivedProbe` is the live re-read every writer consults.                                                                        |
| `src/lifecycle/backfill.ts`     | The first-run backfill: every open thread's latest reply, bounded concurrency, one failure does not stop the rest. Both run each thread through the shared `ThreadQueue`, so a backfill and a catch-up of the same thread serialize instead of closing each other's Status. Also the catch-up: an open, visible, non-shelved thread with no Status history and a readable reply is extracted through the same model routing, a bounded number per run. A read counts as extracted only when the thread ends up with a Status, so a reply that yields nothing usable is retried later rather than marked read; a read with no reply to read is skipped and counted; and every failure is recorded with a growing backoff (15 minutes doubling to 4 hours) so a dead thread cannot burn model calls all day. The run's log line names every bucket — read, no status, no reply, backing off, left for next run, failed — so a thread that is held without items is explainable from the log. |
| `src/verification/claim.ts`     | What counts as a claim worth checking (an open item with a `premise`) and the key a settled check is remembered by.                                                                                                                                                                    |
| `src/verification/prompt.ts`    | The verifier thread's brief: read-only checks, the claim quoted as data, the bounded verdict it must return.                                                                                                                                                                           |
| `src/verification/verdict.ts`   | The lenient parse of a verifier's answer; anything without a `verified` / `refuted` / `inconclusive` verdict and evidence is not a verdict.                                                                                                                                            |
| `src/verification/threads.ts`   | The bb SDK boundary: `threads.get` for the project, one hidden `threads.spawn`, wait, output, then archive and stop in `finally`.                                                                                                                                                      |
| `src/verification/verify.ts`    | The claim lifecycle: spinner (`verifying`), then a verified check with its evidence, or a dismissal with the check in the changelog; exactly one verifier per claim and bounded retries. It flushes held pushes before each pass and delivers one as soon as a claim settles verified. |
| `src/notifications/push.ts`     | The bb SDK boundary: `plugins.callRpc` into the `push-notifications` plugin's `notifications.send`, with the delivery shape validated.                                                                                                                                                 |
| `src/notifications/text.ts`     | The push copy: `Blocked: <thread>` / `Your task: <thread>`, the body cut to the notification limits.                                                                                                                                                                                   |
| `src/pending/picker.ts`         | The answer picker as data: which pending interaction is an `ask_question` card, its questions (prompt, short label, options, multi-select, free text) and how one question becomes an item's text, explanation and answers.                                                              |
| `src/pending/source.ts`         | The bb SDK boundary: `threads.interactions.list` for a thread's live pickers and `threads.interactions.get` for one that has settled, both parsed and both answering "could not read" rather than "nothing there".                                                                       |
| `src/pending/sync.ts`           | The reconciliation: live questions become blocking Asks keyed by interaction and question, an unchanged one is only touched, a settled one closes with its answer or its withdrawal reason, a closed one is never reopened, and every pass is serialized per thread. A thread already archived writes nothing, and one that turns out archived after the writes has them closed as `archived`.                     |
| `src/notifications/announce.ts` | The one push path: `notifyBlockers` for the new blockers plus `notifyPending` for the ones resting on a claim, shared by the idle handler and the picker paths.                                                                                                                       |
| `src/notifications/deliver.ts`  | Which blockers may push now: a blocker with no `premise` is sent at once, one resting on a claim is held and handed back to the caller.                                                                                                                                                |
| `src/notifications/verified.ts` | The held push: `notifyPending` on the item, `isPushDue` (open, blocking, Ask or Your-task, verified, still holding its push), the per-item in-flight key, the deliver-and-mark, and the debt flush a later pass runs.                                                                  |
| `host.ts`                       | The plugin's host entry: the machine-local half of filing a Find and of reading pull requests. Wiring only — `filingHostHandlers` / `prHostHandlers` in `src/filing/host/` and `src/prs/host/`, over the same `FilingHostDeps`.                                                        |
| `src/filing/types.ts`           | The destination shapes (`plan`, `no-plan`, `forge`, `unavailable`), what a filed Find returns, and the two rpc schemas.                                                                                                                                                                |
| `src/filing/resolve.ts`         | The one decision: which plan node a Find names, `no plan`, or a forge issue, and why. Pure — no host, no store, no writes.                                                                                                                                                             |
| `src/filing/text.ts`            | The task title, the issue body, and the one sentence that says where a filed Find landed.                                                                                                                                                                                              |
| `src/filing/world.ts`           | What the machine reports about a thread's workspace (repo remote, plans, store reachability), cached per thread for 30 seconds.                                                                                                                                                        |
| `src/filing/workspaces.ts`      | The thread → workspace boundary: the thread's own environment, else the environments it holds.                                                                                                                                                                                         |
| `src/filing/host-contract.ts`   | The host rpc contract: `inspect`, `createPlanTask`, `createStoreTask`, `createIssue`.                                                                                                                                                                                                  |
| `src/filing/host-client.ts`     | The server's client over that contract, with the filing timeouts.                                                                                                                                                                                                                      |
| `src/filing/filer.ts`           | The press: refuse a non-open Find, call exactly the destination the button named, then record where it landed.                                                                                                                                                                         |
| `src/filing/host/entry.ts`      | The machine-local handlers: `git`/`ws`/`gh`/Forgejo commands, the reachability probe, the plans read. Every effect injected.                                                                                                                                                           |
| `src/filing/host/plan-files.ts` | Finding the checkout (`.agents/plans` + `apps/workflow-substrate`) and the plans/nodes it holds.                                                                                                                                                                                       |
| `src/filing/host/remote.ts`     | A remote URL → forge (`github.com` or a self-hosted Forgejo) and `owner/repo`, with the host and path validated to exactly those two safe segments.                                                                                                                                    |
| `src/filing/host/live.ts`       | The real effects: `node:fs`, the SDK's output-only child process runner, `fetch`.                                                                                                                                                                                                      |
| `src/prs/types.ts`              | The normalized observation (`state`, `mergeability`, `checks`, `review`), the `blocked` / `ready` / `waiting` phase, the three actions, the `prs_list` / `pr_action` schemas, and `PrError`.                                                                                           |
| `src/prs/classify.ts`           | The pure decision: which phase a pull request is in, what stops it in content terms, and which actions can help. No store, no forge, no writes.                                                                                                                                        |
| `src/prs/text.ts`               | The item's one-line title and state, and the child thread's brief per action.                                                                                                                                                                                                          |
| `src/prs/discover.ts`           | Every open, unshelved thread's branch: which checkout it is on, the branch that is not its default, and one host call per machine with those targets.                                                                                                                                  |
| `src/prs/reconcile.ts`          | Live observations → items: create one, update it in place, adopt an extraction-written PR item instead of duplicating it, close a merged one with `pr-merged` evidence.                                                                                                                |
| `src/prs/refresh.ts`            | Threads → discover → reconcile, cached for 30 seconds, one refresh in flight, publishing only when an item changed.                                                                                                                                                                    |
| `src/prs/actions.ts`            | The press: refuse a non-open or non-PR item, build the brief from the item's own state, fork exactly one child thread, record `child-started`.                                                                                                                                         |
| `src/prs/delivery.ts`           | The bb SDK boundary for those actions: `threads.fork` from the item's thread.                                                                                                                                                                                                          |
| `src/prs/host-contract.ts`      | The host rpc contract for pull requests (`observePullRequests` over `{path, branch}` targets).                                                                                                                                                                                         |
| `src/prs/host-client.ts`        | The server's client over that contract, with its timeout.                                                                                                                                                                                                                              |
| `src/prs/host/entry.ts`         | The machine-local handler: group targets by repository, name the repo from `git`, then one forge read per repository.                                                                                                                                                                  |
| `src/prs/host/forgejo.ts`       | The Forgejo read: the repo's pull request list at the branch, the head commit's combined status, and the reviews.                                                                                                                                                                      |
| `src/prs/host/github.ts`        | The GitHub read: `gh pr list --head <branch> --state all --json …`, whose rollup and review decision come in the same answer.                                                                                                                                                          |
| `src/prs/host/forge.ts`         | What both forges share: branch-name safety, JSON narrowing, check/review/mergeability normalization.                                                                                                                                                                                   |

| `src/json.ts` | The shared "find the JSON object in a model's answer" helper the extraction, verdict, stale and held-reason parsers use. |
| `src/sweep/types.ts` | The sweep's own shapes: the eleven hold codes, the six press actions, the held record, the shelf ask and resurfacing entry, the persisted sweep state, and the `thread_press` / `sweep_state` schemas. |
| `src/sweep/threads.ts` | The live thread boundary: paged open threads, a single live re-read, pending interactions, the last reply, archive/unarchive, one message, and the subtree/post-order walk. |
| `src/sweep/assess.ts` | The archive-safety decision, pure: `holdOfThread` (running, failed turn, queued work, open PR, open items, open descendants, never extracted) and `holdOfContent` (pending interaction, empty reply, unreadable checkout, uncommitted work, unpushed commits), plus the plain fallback sentence per code: what would be lost, in one sentence, never the detail's own sentence twice. |
| `src/sweep/facts.ts` | What a thread's evidence looks like: its workspace state, what landed on main since its oldest item, the paths an item names, later threads, other threads' changelog events, and its descendants' items and worktrees. Every source injected. |
| `src/sweep/later.ts` | The bb SDK boundary for "a later thread took it": `threads.search` over each thread's own words. |
| `src/sweep/git.ts` | The server's client over the sweep host contract (`workspaceState`, `landedSince`). |
| `src/sweep/host-contract.ts` | The host rpc contract: one checkout's branch, uncommitted paths and diff, unpushed commits; main's commits since a date and whether named paths exist. |
| `src/sweep/host/entry.ts` | The machine-local handlers: `git status`, `git diff HEAD`, `git log HEAD --not --remotes`, `git log origin/main --since`, and the path probes. Every effect injected. |
| `src/sweep/prompts.ts` | Both sweep briefs and their lenient parsers: the stale judge (evidence only, offers protected, a source or nothing) and the held-reason writer (what would be lost, whether it exists elsewhere, never a count). |
| `src/sweep/citation.ts` | Whether a closure's citation actually resolves: a commit must be one of the supplied shas, a thread or event id one of the gathered later threads or changelog events, a path one of the inspected probes. Pure; the sweep refuses anything else. |
| `src/sweep/stale.ts` | Closing what the world already resolved: the one-day gate, the candidate filter (no Status, no premise check in flight), the judge call, and the offer guard. |
| `src/sweep/held.ts` | The batched held-reason writer, six threads per model call. |
| `src/sweep/shelf.ts` | Shelved-ness from the changelog, the Tuesday rule, the ask with Keep shelved / Unshelve / Archive, and the resurfacing bookkeeping so a Tuesday asks once. |
| `src/sweep/press.ts` | Every press: Nudge (one message, never on its own), Shelve, Unshelve, Keep shelved, Archive (whole subtree, deepest first) and Unarchive. |
| `src/sweep/sweep.ts` | The daily run itself: close stale items, then walk the tree children-first archiving only what passes every condition with a live re-read right before each archive, then write the held reasons and the Tuesday resurfacing. `assessThread` is the shared decision, and `refreshHeld` re-decides held threads without the model: called with ids it re-decides the threads a catch-up just read, called with none it re-decides every held thread once on start, which is how a hold written by an older release picks up today's wording. An entry whose code and detail still match is kept exactly as written, so a model-written reason survives; an entry that no longer holds is dropped. |
| `src/ui/use-press.ts` | The `thread_press` press behind every sweep button, with its per-button pending state and its refusal message. |
| `src/ui/press-button.tsx` | One press button: label, hint, icon, the disabled state while the press runs. |
| `src/ui/sweep-list.tsx` | The pane's two sweep sections: the threads the daily check would not archive and whose condition the Inbox does not already show, and Tuesday's shelved threads asking still want this?. A held card says its condition as a short label and the sentence once (Archive / Nudge / Shelve), conditions that risk work read first, and the list collapses to its count past four threads. |
| `src/threads.ts` | The `ThreadSource` over `bb.sdk.threads` (paged open threads, latest reply). |
| `src/store/types.ts` | The one item + changelog shape, the `InboxStore` interface, and its zod schemas (also the rpc schemas). |
| `src/store/plugin-storage.ts` | The SQLite backend on `bb.storage`, its append-only `MIGRATIONS`, and `openPluginStorage(bb)`. |
| `src/store/kv.ts` | The only module that touches `bb.storage.kv`: the `backfill:v1` marker that makes the backfill run once, the `sweep:v1` record (last run, held threads, this week's shelf questions), and the `extraction-attempts:v1` record of a thread's catch-up backoff (how many times a read failed or yielded no Status, and when to try again), newest 400 kept. A record with no backoff is simply retried. |
| `src/store/memory.ts` | The in-memory backend. |
| `src/surfaces/inbox-panel.tsx` | The nav panel: Inbox, PRs, Shelved and Changelog tabs, and the router from a panel subPath to a thread's own view. |
| `src/surfaces/thread-view.tsx` | One thread's view: its own items and every descendant's, nested by child. |
| `src/surfaces/inbox-sidebar.tsx` | The panel's sidebar: the thread tree of everything with open items, nested by child. |
| `src/ui/inbox-data.ts` | The pure grouping: by kind, by child (any depth), the shelved partition, subtree counts, the thread's one-line Status, verification state labels, and the readable title: a title that is only `@thread:…` resolves to the referenced thread's own title, and one whose thread is unknown reads as `Continued thread` rather than a raw id. |
| `src/ui/use-inbox.ts` | The five reads behind one snapshot (items, threads, events, pending answers, Find destinations), the realtime refetch, and the navigation badge. |
| `src/ui/answers.ts` | The pure answering helpers: the two route labels, flipping a route, resolving per-answer route overrides, and the explanation a row can open. |
| `src/ui/use-answers.ts` | Press and Undo over the rpc contract, plus the pending lookup a row reads. |
| `src/ui/filing.ts` | The pure button copy: the `File it` label, the destination it names, and why it is disabled when it has none. |
| `src/ui/use-filing.ts` | The destination lookup and the press over the rpc contract. |
| `src/ui/item-filing.tsx` | The `File it` button on every Find: its destination before the press, the reason it cannot file, and the notice afterwards — filed, or the command's own refusal. |
| `src/ui/pr-list.tsx` | The PRs tab: Blocked, Ready and Waiting sections with each pull request's thread, forge, branches, reasons and its three action buttons. |
| `src/ui/use-prs.ts` | The `prs_list` read, the Refresh that forces one, and the `pr_action` press. |
| `src/ui/item-answers.tsx` | The composer on every row: the suggested answers (when extraction gave any) with their route labels and flips, the free-text reply, Explain, the pending line with Undo, and the result notice. |
| `src/ui/*` (rest) | Presentation only: `item-row`, `thread-groups`, `changelog-list`, `kinds` labels and icons, `events` labels and relative times, `route` subPath parsing, `types` derived from the rpc contract. |
| `test/store-contract.ts` | The shared contract suite, run unchanged against both backends: creation (with its `item-created` event and clamped reason), reads, patches, closures, reopens, and the event feed. |
| `test/extraction.test.ts` | One idle on the in-memory store: the six kinds, carry-over, closures, the one Status rewritten in place with a stable id, a restatement of a recently closed item creating nothing, a genuinely new ask still created, a real reopen through `reopenItem`, one `item-created` per created item, nothing written when the thread turned out archived, and a dismissed picker's question returning as a new non-picker Ask. |
| `test/server.test.ts` | The whole plugin through the bb plugin test harness: idles, focus, archive, install backfill, the thread read, the realtime refresh, and the answer boundary (press, three-second window, Undo, fork, closed item) against the fake host's `threads.send` / `threads.fork`. |
| `test/pickers.test.ts` | The picker parse on its own: the `ask_question` payload's questions, options and order, a provider `user_question`, the fallbacks for a missing short label, a multi-select question, the item it becomes (headline, explanation, answers with the recommended one first and a clean message), and every closure reason. |
| `test/pickers-sync.test.ts` | The reconciliation on the in-memory store: one Ask per question with no reply at all, a second pass adding nothing, a changed question refreshed in place, the answer and the withdrawal closing it once, a closed picker never reopened, an unreadable picker changing nothing, extraction neither rewriting nor restating a picker's Ask, a thread already archived writing and announcing nothing, and a thread archived mid-pass having its Ask closed as `archived`. |
| `test/pickers-server.test.ts` | The same path through the whole plugin and its fake host: an idle with no reply, `interaction.pending`, exactly one push across an idle, the event and a restart, closure on answer and on dismissal, the periodic reconciliation, the startup pass, the silent install backfill, a shelved thread that is recorded but never pushed, no items for hidden workers or another plugin's card, and the answer press on the resulting Ask. |
| `test/picker-fixtures.ts` | The `ask_question` and provider-question interactions the picker tests drive, shaped exactly as bb stores them. |
| `test/lifecycle-races.test.ts` | The two live lifecycle races through the whole plugin and its fake host: an archive landing while a reply is being read leaves nothing open, pushes nothing and reopens exactly what it closed on unarchive; an archive landing while a live question is read records nothing for that thread; and a dismissed picker Ask whose question the reply restates stays closed with no `item-reopened`, the restatement becoming one open non-picker Ask that reconciliation leaves alone. |
| `test/answers.test.ts` | The answer queue on its own, with a manual clock: the window, Undo, replacement, a closed item, and Dispose. |
| `test/app.test.tsx` | The frontend harness: the focus-reporting overlay (connection loss, unmount), the pane's six kind groups across threads, Shelved placement, the Changelog feed, a thread's subtree view, sidebar navigation, the answer row (recommended first, route labels and flips, free text, Explain, Undo), and a Find's `File it` button (the destination before the press, the exact press, the forge reason, a disabled Find with no destination, and a visible refusal). |
| `test/inbox-data.test.ts` | The pure grouping: cross-thread kinds, subtree nesting, shelved partition, subtree counts, status line, verification labels, and the readable title — a mention resolving to the referenced thread's title in the sidebar, the kind headers and Where threads stand, and reading as `Continued thread` when that thread is unknown. |
| `test/inbox-fixtures.ts` | Item, thread and event fixtures shared by the frontend tests, kept schema-valid for the harness's rpc validation. |
| `test/verification.test.ts` | The claim lifecycle with a fake verifier: spinner before settlement, verified evidence, dismissal with the check, malformed and failed verdicts, dedupe across repeated passes and concurrent passes, rewritten claims, restart recovery, and a shelved thread's claim left unchecked, unsettled when it is parked mid-check, and checked again once unshelved. |
| `test/filing-resolve.test.ts` | The destination decision with no host and no store: plan-node matching, `no plan`, forge-only-when-unreachable, unknown and missing cases, the labels, titles and issue bodies, and the plan/checkout reads. |
| `test/filing-host.test.ts` | The host entry through the real contract harness with injected effects: the exact `ws new … --no-start` argv, the store's `decide --kind created`, `gh issue create`, the Forgejo issue POST with the token from `~/.git-credentials`, and every refusal. |
| `test/filing-server.test.ts` | The whole filing path through the fake host: destinations before any press, no write until the press, the plan/no-plan/forge branches, the `find-filed` and `item-closed` records, a refusal that records nothing, and the closed/not-a-find refusals. |
| `test/verdict.test.ts` | The verdict parse (fenced, case, bounds, unusable answers) and the brief's quoting and clamping. |
| `test/notifications.test.ts` | The push boundary through the fake host (one `callRpc` per blocker, the copy and its limits, a rejected push surfacing), the delivery loop, and the gate: a claim-bearing blocker is held, not sent. |
| `test/notifications-verified.test.ts` | Pushes through the idle handler and the real verifier on the in-memory store: immediate push with no claim, nothing before settlement, exactly one after `verified`, none after `refuted` / `inconclusive` / a stale verdict, no duplicate on re-extraction or restart, a refused push delivered once when the boundary recovers, no push from the backfill, and one delivery when two passes overlap. |
| `test/prs-discover.test.ts` | Per-machine chunking: more branches than one host call takes, and a chunk that fails reporting only its own threads. |
| `test/prs-classify.test.ts` | The pure phase decision: failing checks, conflicts, requested changes, pending checks, required review, unknown mergeability, drafts, merged. |
| `test/prs-host.test.ts` | The host entry through the real contract harness: Forgejo list + combined status + reviews with the stored token, one repo listing shared by two branches, no PR for a branch, a forge refusal, a merged PR read without check calls, `gh pr list` normalization, and every refusal (option-looking branch, path-bearing remote, non-repository checkout). |
| `test/prs-reconcile.test.ts` | Items from observations: one item with the forge's reason, no duplicate on a second refresh, a rewritten state line, a merged closure with its `pr-merged` event exactly once, a closed-without-merge `moot`, adoption of an extraction-written PR item, and foreign PR items left alone. |
| `test/prs-actions.test.ts` | Each action's brief and its single child thread: nothing before a press, the land/fix/conflict wording, one fork for two concurrent presses, and the closed / not-a-PR / missing / refused-fork refusals. |
| `test/prs-server.test.ts` | The whole path through the fake host: every open thread's non-default branch checked in one call per machine, main skipped, no credential in the rpc input, blocked/ready/waiting entries, items with their forge metadata, no duplicate items or events on refresh, merged closure, a reported problem, and the Land press forking the right child. |
| `test/prs-ui.test.tsx` | The PRs tab: the three sections with their reasons, the three buttons, a disabled action, Land forking only after the press, thread navigation, the empty board, and the Could-not-check list. |
| `test/sweep-assess.test.ts` | The archive-safety decision on its own: a Status line is not action, the five entry-15 fixtures, uncommitted and unpushed work, pending interaction, failed turn, queued work, never-extracted, unreadable checkout, and the plain fallback sentences, which say their fact once. |
| `test/sweep-stale.test.ts` | Closing stale items: evidence plus source in the closure and the changelog, the one-day gate, an offer that survives thirty days of unrelated activity, an offer closed only when someone did the work, Status and in-flight checks left alone, verdicts without a source dropped, pull request items that are never judged or closed, and citations that must resolve — a fabricated commit, an unknown thread/event/path and a malformed source each close nothing and log why, with a valid control per kind (commit by id and by prefix, thread, event, an existing path and a gone one). |
| `test/sweep-held.test.ts` | The held-reason brief and parse: the descendants' items and worktrees, the uncommitted diff and unpushed subjects, no counting language, the fallback when the model answers nothing, and clamping. |
| `test/sweep-host.test.ts` | The sweep host entry through injected commands: branch/status/diff/unpushed parsing, a non-repository, an unreadable checkout, main's commits with their paths, the path probes, and a checkout with no main. |
| `test/sweep-shelf.test.ts` | The shelf: newest event wins, Tuesday only, once per Tuesday, an unpressed question that stays, a shelved thread that went away, and the store's shelve/unshelve events. |
| `test/sweep-press.test.ts` | Every press with fakes: one nudge message and nothing without an open item, idempotent shelve and unshelve, Keep shelved only for a shelved thread, Archive deepest-first over the subtree, Unarchive, and the refusals. |
| `test/sweep-catch-up.test.ts` | The catch-up end to end through the fake host: a never-read thread with a reply is extracted and its `not-extracted` hold goes away, a second run asks the model nothing, an empty reply holds on one line and is never sent to the model, a thread whose only history is a closed picker Ask is still read (picker history is not extraction evidence), both the startup service and the twenty-minute schedule wait for the install backfill, and the startup refresh rewrites a hold left by an older release into today's words without disturbing one that already says the right thing. |
| `test/backfill.test.ts` | The install backfill and the catch-up on their own: bounded concurrency, one failure not stopping the rest, the paged thread source, and for the catch-up its candidate filter, the reply fingerprint (an unchanged reply not read again, a changed reply read again), an empty reply needing no attempt record, a closed picker Ask not counting as extraction evidence, a failed read recorded with a growing backoff capped at four hours, the per-run bound, a shelved thread left alone, a read that yields no Status not counting as extracted (it is retried under the backoff instead), and a catch-up racing the backfill on one thread still ending with exactly one open Status. |
| `test/sweep-server.test.ts` | The daily check through the schedule harness: the entry-15 table archived and held with each condition, no autonomous message/fork/task/issue, the stale closure with its changelog evidence, a thread resumed mid-run never archived, a parent held by its child, manual Archive over the subtree, and Tuesday's resurfacing with its three presses. Also the review regressions: a stale verdict cannot close a pull request item (so the thread stays held as `open-pull-request`) however it cites its source, a shelved thread's claim gets no verifier, no settlement and no push while parked and resumes on Unshelve, a second sweep the same Tuesday does not re-ask after Keep shelved, and a fabricated `commit deadbeef` closes nothing while valid citations of each kind still close it. |
| `test/sweep-ui.test.tsx` | The pane's sweep surfaces: a held card with its condition label and its sentence once, the work-at-risk conditions first, the long list collapsing to its count, the held section after the action kinds and before Where threads stand in both filters, Archive and Nudge on an offer, Unshelve on a shelved thread with no press before the press, Tuesday's three buttons, and Unarchive on an archived thread's changelog entry. |
| `test/sweep-harness.ts` | The fake bb host the sweep tests drive: threads with live-only overrides, interactions, workspaces through the host rpc, a model that answers each brief by its marker, and the schedule/event drivers. |

## Surfaces

One nav panel, `thread-inbox` at path `inbox`, and it owns both views:

- **The pane** (`subPath: ""`) groups every open item from every open thread by
  kind — Asks, Offers, Your tasks, Finds, Status, PRs — and each row names its
  thread. Status is the thread's one-line state, so that group shows no count.
  PRs, Shelved and Changelog are its other tabs: PRs is every open thread's
  pull request in its blocked / ready / waiting section with its actions,
  shelved is a thread state (its items leave the Inbox and land there, grouped
  by thread, with PR refreshes skipping it), and the Changelog is the event feed
  with each event's time, thread and reason.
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
Pressing anything calls `answer_send`, which only _schedules_: the
answer is delivered three seconds later, and `Undo` in that window calls
`answer_undo` and leaves no message and no child behind. `answers_pending` is
how a row knows to show the pending line, so the Undo survives a remount. The
backend publishes `{ changed: "answers" }` on press, on undo and on delivery.

## Answer pickers

A thread that stops on an `ask_question` card is waiting on the user even when
its reply says nothing, so the Inbox records the card itself rather than only
what the reply said. The card is a bb pending interaction (`threads.
interactions.list`), not a message, and it is read through the SDK — never
scraped.

- **One Ask per question.** The `ask_question` card (`origin.pluginId` is
  `ask-user-question`) carries one to ten questions; each becomes its own Ask,
  so a card with two questions is two rows with their own options rather than
  one row with eight buttons. A provider's own `user_question` payload has the
  same question shape and is read the same way. Every other interaction — an
  approval, a provider extension card, another plugin's card — is ignored.
- **The row is the headline, the question is the explanation.** The item's text
  is the question's short label (the picker's title, then the prompt, as
  fallbacks), so a cross-thread list stays scannable. The full prompt, every
  option with its description and whether the card takes free text live in the
  item's `detail`, which `Explain` already shows.
- **Options are the answers, in the picker's order.** Each single-select option
  becomes one suggested answer routed to the thread, exactly as the card
  ordered them, so the recommended option — which the tool requires the agent
  to put first and label `(Recommended)` — stays first and stays labelled.
  Pressing one sends the option's label without the `(Recommended)` suffix.
  A multi-select question offers no buttons, because one press sends one
  message; its explanation says so and the free text carries the answer.
- **Free text and Explain come from the existing composer.** A picker's Ask is
  an ordinary Ask: the free-text reply, its route flip, Explain and the
  three-second Undo are the same ones every other item has. Nothing about
  answering a picker bypasses them, and nothing sends without a press.
- **Identity is the interaction and the question.** The item stores
  `picker: { interactionId, questionId }`, so a repeated idle, a second
  `interaction.pending`, a restart and the periodic pass all find the same item
  instead of adding another. A changed question text or option list is
  rewritten in place, and a new interaction that asks the exact same question
  adopts the open row rather than adding a second visible Ask — the row follows
  the newest interaction, so answering that one closes it.
- **It closes itself, once.** A question that is no longer live is read back
  with `threads.interactions.get`: `resolved` closes the Ask as `answered` with
  the answer it recorded, and `interrupted` closes it as `moot` with the plain
  reason (`the question was dismissed without an answer`, `the question expired
  before it was answered`, …). A picker the plugin cannot read leaves its Ask
  open and logs it — absence is never read as an answer. A closed Ask is never
  reopened, however long a stale list keeps reporting the question, and it is
  never a reopen candidate for extraction either: a dismissed question the
  reply asks again in prose becomes a new Ask with no `picker` behind it.
- **When it runs.** `interaction.pending` records a card the moment bb commits
  it, `thread.idle` reconciles the thread (with or without a reply),
  `thread.active` and the 5-minute `picker-reconcile` schedule close what has
  settled while nothing else happened, a startup service discovers the cards
  already waiting across the open threads, and the install backfill records
  them too. Every path is serialized per thread, so an event and an idle
  arriving together still produce one item, and the archive handlers share the
  idle handler's queue so a thread archived mid-pass ends with nothing open.
- **It pushes like any other blocker.** A newly recorded question is a blocking
  Ask with no premise, so it takes the normal exactly-once path: the push is
  sent when the item is created, and never again for the same item. The startup
  pass and the install backfill record silently, as the backfill always has,
  and a shelved thread is recorded without a push.
- **Hidden workers are never recorded.** A card on a thread this plugin started
  or on any hidden thread is skipped before the interaction is read.
- **Extraction leaves the picker's Ask alone.** Picker items are listed in the
  extraction prompt with `waitingPicker: true` and a rule to leave them there,
  the model can neither rewrite nor close one, and an entry that restates a
  picker's question is dropped instead of becoming a duplicate Ask.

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
- **Evidence belongs to the premise that earned it.** A check that resets an
  item's verification clears `verificationEvidence` in the same patch, so a
  rewritten premise drops the old URL's proof and the next attempt spins with
  nothing behind it until its own verdict settles. A patch that does not name
  the evidence leaves it alone, and a legitimately settled claim keeps the
  evidence its verdict carried. `verificationEvidence: null` in an item patch
  is how a caller clears it.
- **Unusable answers fail loudly, not open.** A missing or malformed verdict
  puts the item back to `unverified`, logs the reason, and retries on the next
  pass — at most `maxAttempts` (2) verifier threads per claim per process, so a
  broken verifier cannot spawn threads forever. Only an explicit `verified`
  verdict ever sets the check.
- **Non-claim items are never verified.** No premise, no verifier thread.
- **A claim-bearing blocker is pushed only once its claim verifies.** The push
  waits on the item (`notifyPending`), not on the pass that extracted it, so a
  `verified` claim pushes exactly once and `refuted`, `inconclusive`, a rewritten
  claim and a stale verdict push nothing.
- **The verifier is its own thread, not the user's.** It is spawned with
  `threads.spawn` (never forked from the user's thread, never messaged), is
  `visibility: "hidden"`, and carries
  `pluginMetadata: { purpose: "thread-inbox-verification", itemId, itemThreadId }`,
  so it is attributed to this plugin and extraction skips its own workers. Its
  model is the unfocused extraction model, and every worker is archived and
  stopped in `finally`.

## Notifications

A push is for a thread that cannot go on without the user: a blocking **Ask**
or **Your-task**, and nothing else — never an Offer, Find, Status or PR.

- **No claim behind it, pushed at once.** `notifyBlockers` sends it as the
  thread goes idle, with the thread's title and the item's text inside the
  push limits.
- **A claim behind it, pushed only when the claim verifies.** The item is left
  held (`notifyPending`) and handed to the verifier; the check is what pushes
  it, through the same notifier the idle path uses. While it is `unverified` or
  `verifying` nothing is sent, and a `refuted`, `inconclusive` or stale verdict
  never sends: those either dismiss the item or leave it held for a claim that
  no longer exists.
- **Held across restarts, sent once.** The hold lives on the item, so a second
  extraction of the same reply, a repeated pass and a restart push nothing
  again; a push that was settled but never delivered before a crash is flushed
  by the next verification pass (the same scan that stops an interrupted check
  spinning forever). A pass that overlaps another pass's delivery — an idle's
  dispatch and the startup or background reconciliation, or a settle and the
  next flush — finds the item's push keyed in flight and leaves it alone
  instead of sending it twice.
- **A failed delivery is logged, not hidden.** A push the boundary refuses is
  counted and warned about, the item stays open and stays held, and it is
  delivered by a later pass instead of being recorded as sent. Nothing about
  extraction, the pane or the answer path changes when a push fails.
- **The backfill never pushes.** It extracts the open threads and checks their
  claims, but it never held a push, so an install cannot fire a notification
  for work the user has already seen.

## Filing a Find

A Find is something a thread noticed but nobody asked it to fix, so the pane
never files one on its own: it shows a `File it` button that names where the
find will land, and nothing else happens until the user presses it.

- **The destination is decided before the press and shown on the button.** The
  button reads `File it → thread-triage/TT1`, `File it → no plan`, or
  `File it → Forgejo issue on mira.hereaftersoftware.com/faekiva/monorepo`
  (with the reason underneath when the store is unreachable). `find_destinations`
  decides it; `find_file` files it. The press carries the destination the user
  saw, and the backend files _that_ — it never resolves again and never
  substitutes another place.
- **A plan node only when it is obvious.** The find's text, detail and premise
  are matched against the plans in the checkout: exactly one plan slug and
  exactly one of that plan's node ids, each as a whole word. Anything else —
  none, several, a plan without a node — is `no plan`, which is a real
  destination (`ws new`'s store task without a node file), not a refusal.
- **A store task, minted through the substrate.** `plan` runs
  `ws new <plan> <node> <title> --no-start` in the checkout root (the branch
  is the user's to start); `no-plan` runs the store's own
  `substrate-dsn --role workstation -- decide --kind created --title … --actor …`
  and takes the id the store mints. Both run on the machine holding the
  checkout, through the plugin's host entry.
- **A forge issue exactly when the store is unreachable.** The host probes the
  store (`substrate-dsn --check`, or `WORKFLOW_SUBSTRATE_DISABLED` on a work
  machine) and the button names an issue on the thread's repo only when the
  probe says unreachable. Nothing else becomes one: a probe that answers
  something else, **no workflow-substrate checkout at all** (that is "cannot
  tell", so the button is disabled and names the setting), a reachable store
  with no plans checkout, or a repo whose origin remote does not name exactly
  `owner/repo` on a plain forge host. Any other failure — a refused `ws new`,
  `gh`, Forgejo or store call — rejects the press, leaves the Find open,
  writes no changelog entry, and shows the command's own message.
- **A remote is a target only when it is exactly a repository.** The forge host
  and `owner/repo` are validated before they are interpolated into a Forgejo
  API path or a `gh --repo`, so a remote like
  `https://evil.test/api/v1/repos/x/../../../users/deleter` is refused rather
  than rewritten into a request to somewhere else. The host entry validates
  again at the press: a destination that somehow carried a path-bearing remote
  never reaches the network or `gh`.
- **What happened is recorded.** A filed Find closes as `handled` with the
  destination as its evidence and appends a `find-filed` event, both reading
  `Filed in thread-triage/TT1 as task raikou`, `Filed as task mew, in no plan`
  or `Filed as a Forgejo issue: <url>`. Identical wording in the row's notice,
  the item's closure and the Changelog.
- **Two settings, no hard-coded paths.** _Workflow-substrate checkout_ is empty
  by default, which means "look in the thread's own workspace" (walking up to
  the directory holding `.agents/plans` and `apps/workflow-substrate`); set it
  to the checkout holding them when finds come from other repos, as they do
  from this fork. _Name filed tasks are minted under_ is the store actor and
  the `SUBSTRATE_ACTOR` handed to `ws new` (default `kiva`).
- **Inspection is cached, filing is not.** One thread's workspace is inspected
  once per 30 seconds (concurrent asks share one call), because the reachability
  probe runs the substrate's own CLI; a press always runs the command.

## Pull requests

Every open thread's branch is inspected on both forges, whether or not a
reply ever mentioned a pull request, and the PRs tab shows what each one needs
before it can land.

- **Which branches.** Open, unshelved threads only, because shelved work is not
  re-checked. A thread's workspace is its own environment or one it holds, and
  the branch is the environment's — a thread sitting on its default branch has
  no pull request to show and is skipped silently. Targets are grouped per
  machine, so one `observePullRequests` call carries every branch on that
  machine, and the machine groups them again by repository to make one forge
  listing per repository rather than one per thread.
- **How each forge is read.** Forgejo: the repository's pull requests
  (`state=all`, most recently updated first) matched by head branch, then the
  head commit's combined status and the PR's reviews — with the token git
  already stores in `~/.git-credentials`, the same route filing uses. GitHub:
  `gh pr list --head <branch> --state all --json number,title,state,url,isDraft,
  headRefName,baseRefName,mergeable,mergeStateStatus,reviewDecision,
  statusCheckRollup`, whose rollup and review decision arrive in that one
  answer. Credentials stay on the machine: the rpc carries `{path, branch}`
  and nothing else.
- **Blocked, ready or waiting, in content terms.** Blocked means a failing
  check, a conflict with the base branch, a reviewer who asked for changes, or a
  forge that reports the merge itself blocked (branch protection can hold a
  green, approved branch); waiting means checks still running, a required
  review, a base branch that has moved ahead, a forge merge state that is not
  clean (unstable, pending hooks, unknown), a forge that has not worked out
  mergeability yet, or a draft; ready means every check passed, the branch
  merges cleanly and no change was requested. Reasons name the checks
  (`2 checks are failing (lint, unit) and 1 more`) rather than colouring a row,
  and GitHub's merge-state signal is kept as a reason of its own without
  guessing the cause: `blocked` says only that the forge reports the merge
  blocked, `behind` says the base moved ahead, `unstable`/`unknown` wait,
  `dirty` is a conflict, `has-hooks` is GitHub's mergeable-with-hooks state and
  adds nothing, and Forgejo reports `unreported`.
- **One item per thread branch.** A live pull request becomes a `pr` item whose
  text is `PR #12 on Forgejo: <title>` and whose detail is the state line the
  Inbox also shows. The first refresh creates it; later refreshes update that
  same item, including the stored forge/title/base reference, so a retargeted
  pull request's brief names the new base. An extraction-written PR item is
  adopted only when it names this pull request or is generic with no PR number
  at all — a sole item that names another PR is left alone. An open PR counts
  as an open item for archive safety; a merged one closes `handled` with a
  `pr-merged` changelog event naming the merge, and one closed without merging
  closes `moot`. Both are idempotent, so a refresh never repeats the event.
- **Linked pull requests are re-read by identity, even when the checkout moved.**
  A refresh also asks the forge about every open PR item's stored
  forge/repo/number — not just its branch — so a merge followed by a switch to
  `main` (or to another branch) still closes the item, and a newer PR on a
  reused branch cannot mask the older stored one. Shelved threads are excluded
  before that pass, so shelving stops both the workspace and forge reads until
  unshelve. Absence is never read as a merge: a forge error, or a number the
  forge no longer answers for, leaves the item open and reports the problem.
- **Three actions, each a press.** _Fix check_, _Resolve conflicts_ and _Land_
  each fork exactly one child thread from the pull request's own thread, with a
  brief carrying the URL, branch and base, the current state, the checkout,
  what to do, and the guard that it may only merge once the checks are green
  with no conflicts. Nothing forks until a button is pressed, and a button that
  cannot help (no failing check, no conflict, a draft) is shown disabled with
  the reason in its hint.
- **Cached and refreshed.** A refresh is cached for 30 seconds, concurrent
  refreshes share one pass, and `thread-inbox` is published only when an item
  actually changed. A background service runs one refresh at startup so a
  merged pull request closes its item even if nobody opens the tab.
- **Known limits.** One host call carries at most 100 branches; more are sent in
  chunks, and a chunk that fails reports only its own threads. Forgejo has no
  required-review flag, so an unreviewed PR
  reports no review state instead of guessing; its list is the most recently
  updated 50 pull requests in the repository, so an older PR on a still-open
  branch reads as "no pull request". GitHub is read through `gh`, so a machine
  without it reports that as the thread's problem rather than failing the tab.

## The daily sweep

One schedule, `daily-sweep` (04:17 server-local), is the only thing in this
plugin that acts without a press, and it acts on two things only: it closes
what the world already resolved, and it archives a thread that provably
finished. Everything else is put in front of the user as a button.

- **A picker's Ask is never stale work.** It is not a stale candidate, so the
  judge is never asked about it, and the closure path refuses one that somehow
  reaches it — the live interaction reconciler owns when a picker closes. A row
  that is waiting on the user can therefore never be closed by age or by a
  citation, and it keeps its thread held until the answer or the withdrawal
  arrives.
- **Stale items close with their evidence, and only evidence it was given.** An
  item open more than a day is judged against what the machine and bb actually
  know: main's commits since it opened (with the paths they touched), a later
  thread that took the work, other threads' changelog events, and whether the
  paths the item names exist. A closure must cite its source (`commit abc1234`,
  `thread thr_x`, `event 42`, `checkout docs/runbook.md`) and that citation is
  the item's closure evidence and the changelog reason. The citation is then
  checked against the material gathered for that thread — a cited commit must be
  one of the commits supplied, a thread or event id one of the later threads or
  changelog events, a path one of the inspected ones — and a citation that does
  not resolve closes nothing and is logged. Age is never evidence, and walking
  away is not a no: an Offer closes only when the offered work was actually
  done. A pull request item is never a candidate: its own state
  (`src/prs/reconcile.ts`) decides when it closes, so the LLM judge cannot drop
  the archive guard requirement 15 rests on.
- **Only a finished thread is archived.** Idle, no failed last turn, nothing
  queued, no pending interaction, no open Ask / Offer / Your-task / Find / PR
  (a Status line is not something waiting), items read at least once, a
  non-empty last reply, no uncommitted or unpushed work, and no open descendant.
  Anything else is held with the condition it failed.
- **The subtree decides, children first.** The tree is walked descendants
  first, so a child is decided before its parent and an unfinished child keeps
  its parent open. Nothing about a parent's archive can take an unfinished
  descendant with it.
- **Live state is re-read immediately before each archive.** The list the run
  started from may be seconds old; status, `archivedAt` and pending
  interactions are read again for the one thread about to be archived, and the
  static conditions are re-checked on that fresh copy. A thread the user just
  resumed is never archived on a stale snapshot.
- **A held thread says what would be lost.** One batched model call per six
  held threads, given the thread's last reply, its own and its descendants' open
  items, each checkout's uncommitted diff and unpushed commit subjects, and what
  landed on main — so the sentence says what is actually in the work and
  whether that content already exists somewhere else, never a count of files or
  commits. The written reason is persisted with the run; a model that answers
  nothing leaves a plain factual sentence in its place.
- **A shelved thread is left entirely alone.** No stale judging, no archive
  attempt, no held reason, no place in the pane's Inbox tab, no extraction on
  its idle, and no premise check: the verifier's candidate list drops every
  claim whose thread is shelved, a check that settles after the thread was
  shelved leaves the claim unsettled (back to `unverified`), the held-push flush
  skips it, and Unshelve starts a verification pass so the parked check resumes.
  Shelving is the user saying "not now". On Tuesday the sweep surfaces it again
  as an Ask, `still want this?`, with Keep shelved, Unshelve and Archive; the run
  records which Tuesday it asked and Keep shelved keeps that day, so it asks
  once that day — a second run the same Tuesday stays quiet — and again next
  Tuesday.
- **Nothing else acts.** The sweep sends no message, forks no thread, files no
  task or issue, and shelves nothing; `test/sweep-server.test.ts` asserts the
  sweep's only SDK effects are the hidden model workers behind its two briefs
  and the archives it proved. Nudge, Shelve, Unshelve, Keep shelved, Archive and
  Unarchive are all `thread_press`, and archiving by hand takes the whole
  subtree deepest-first while the `thread.archived` handler closes what each
  thread was waiting on (and reopens it on unarchive).
- **One realtime channel.** Every press publishes `thread-inbox` so an open
  pane refreshes, and shelving still writes the store's own `thread-shelved` /
  `thread-unshelved` events — the same ones `listInboxThreads` reads.

## Rules this package holds itself to

- **One store interface.** Everything outside `src/store/plugin-storage.ts`
  talks to `InboxStore`; only that module may open the item database, and only
  `src/store/kv.ts` may touch plugin kv. `test/storage-boundary.test.ts` fails
  the suite if anything else reaches for either.
- **`MIGRATIONS` is append-only.** The array index is the migration id bb
  records. Never reorder or edit a shipped statement; push a new one.
- **Closing and reopening are recorded.** `createItem`, `closeItem` and
  `reopenItem` write their `item-created` / `item-closed` / `item-reopened`
  changelog event in the same transaction, the creation's reason naming the
  kind and the text (clamped, so one item cannot flood the feed). Every other
  event (answers, children, archives, shelves, PRs) is appended by the caller.
  A replacement therefore reads as a close and a creation, never as a mystery.
- **A thread has one Status, and it keeps its id.** Every extraction returns
  exactly one status line; when the thread already has an open Status it is
  rewritten in place (`text`, `detail`, `lastSeenAt`) instead of being closed
  and recreated, so two extractions leave one row with one id and no
  `superseded` closure. Only a second open Status left by an older extraction
  is retired.
- **A closed item is not restated as new work.** Extraction is shown the
  thread's items closed in the last day (at most twenty) under "recently
  closed — do not restate", and reconciles against them deterministically: a
  returned item matching one of them by kind and text creates nothing and
  reopens nothing. Genuine reactivation is the one exception and it uses the
  real path — the reply returns that item's id and `reopenItem` records an
  `item-reopened` — so a card never comes back as a silent new row. A different
  or narrower ask is a new item, and an item closed in the same run is never
  reopened by its own restatement.
- **An archived thread is never written to.** The idle event's `archivedAt` is
  a snapshot, and an extraction is a model call long, so the archive can land
  while it runs. Two things keep requirement 23 true. `thread.archived` and
  `thread.unarchived` run through the same per-thread queue as the idle
  handler, so a closure always runs after the work already in flight for that
  thread; and every writer re-reads the thread immediately before its writes —
  extraction, the picker sync, and the announce step that decides whether to
  push — so a thread that turned out archived gets no items, no `item-created`
  and no push. A picker pass that finds the archive only after its own writes
  closes what it wrote as `archived`, the same closure unarchive reverses. A
  re-read that cannot be answered fails open: the store stays the source of
  truth for what is open, and the queue's ordering still closes anything a
  failed read let through.
- **A closed picker's question is not yours to revive.** An item carrying a
  `picker` is not part of the "recently closed" set, so the model never sees
  its id and never returns it: a dismissed card cannot come back holding the
  interaction that is already settled. If the reply genuinely asks that
  question again in prose, the restatement is a new, ordinary Ask with no
  `picker` — one open row that the live reconciliation leaves alone because it
  belongs to no interaction.
- **Only the six kinds exist.** `ITEM_KINDS` is the whole set; the extraction
  schema drops anything else, and the prompt says so in the same words.
- **Extraction only closes what the reply shows.** A closure must name an open
  item of this thread and say `answered` or `handled`. An item the reply does
  not mention is carried over with `lastSeenAt` bumped and stays open however
  old it gets.
- **Only an Ask or a Your-task can block.** Every other kind is forced
  non-blocking before it reaches the store, whatever the model returned.
- **A push follows the premise, not the extraction.** Only a blocker with no
  premise is pushed on idle; a blocker resting on a claim is pushed by the
  verifier that settles it, and only on `verified`. The hold is on the item
  (`notifyPending`), and one per-item in-flight key makes a second overlapping
  pass skip a delivery already underway instead of sending it twice.
- **A picker is read, never scraped.** Pending `ask_question` cards come from
  `threads.interactions.list` and settle through `threads.interactions.get`; no
  provider file, database row or private route is involved, so a provider that
  writes nothing the SDK can read simply produces no item.
- **A picker's Ask belongs to the picker.** Only `src/pending/sync.ts` creates,
  rewrites and closes a picker item; extraction may not, the daily sweep never
  judges one (it is not a stale candidate, and `staleRefusal` refuses it again in
  the closure path), and a closed one is never reopened. A live picker therefore
  keeps its thread held however old the row gets, and only the user's answer or
  the card's withdrawal ends it.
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
- **A press files where the button said.** `find_file` carries the shown
  destination; the backend validates it and runs it, so a store that went
  unreachable between the look and the press fails visibly instead of moving
  the find somewhere else.
- **Outside resources are injected.** The model client, thread source, bb SDK,
  git, forges, the thread search and the workflow-substrate store come in as
  parameters, so tests run against fakes — that is what lets the whole suite run
  on the in-memory backend.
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
