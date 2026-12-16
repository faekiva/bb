# Codebase Guidelines

## Task Completion

- Carry the requested change through implementation, relevant verification, and fixes for failures it causes. Continue authorized, reversible local work without asking for approval at each step; ask when a missing user decision blocks progress.
- Match verification to the change. Once relevant checks pass, broaden or repeat them only for new changes, failures, or unresolved concerns.
- Read the linked guidance when its topic applies to the task.

## Code And Contracts

- Code comments are forbidden, except for semantic tool directives and Plugin SDK declaration comments.
- When renaming a domain concept, search project-wide for stale names in variables, files, query keys, constants, tests, and docs; TypeScript only catches type references.
- Parse and validate data at system boundaries, then pass typed values internally. Restrict `unknown` and `as X` casts to genuinely unknowable boundaries and narrow immediately.
- Keep one-off types local; share types only for real cross-package contracts.
- Optional or nullable fields must represent meaningful absence. Fill defaults once at the server boundary and pass explicit values through internal routes, commands, and persisted events.
- Delete accepted-but-ignored route or command fields, or implement them end to end. Document route and command behavior when it is non-obvious.

## Server And Daemon

- The server owns product policy: defaults, instructions, manager behavior, tool lists, and thread behavior. The host daemon owns host-local primitives, provider translation, runtime/session management, and workspace execution.
- Return raw host-local data from the daemon; assemble product behavior on the server. Move responsibility across this boundary only when the change requires it.
- `HOST_DAEMON_PROTOCOL_VERSION` is `10_000 + upstream's value`, so our bumps never collide with theirs. Increment it for every server/daemon wire change — types, requiredness, defaults, or meaning — across session payloads, WebSocket messages, and host RPC commands/results. `HOST_DAEMON_COMPATIBLE_PROTOCOL_VERSIONS` accepts only the current value, so an unbumped change is silently misparsed. A wire change the fork makes itself raises `protocolBumps` in [scripts/fork-protocol.json](scripts/fork-protocol.json), the same overlay that declares the field reasons and the wire-surface strips the mechanical sync folds into the generated contract files.
- Never lower the number, and never carry a second one to keep an enrolled machine alive: a daemon installs only on a strictly higher server protocol version, from this server's `/install/bb-app.tgz`, and cannot downgrade itself. So deploy the server first, and resolve an upstream bump conflict to `10_000 + theirs` (or current + 1 when that is at or below current). A host-daemon or runtime behavior fix that must reach enrolled machines raises `protocolBumps` too, even with no wire change: a machine whose protocol already matches never re-downloads the artifact. `bb machine retry-update <id>` only forces a machine the server has already rejected for protocol mismatch.
- A plugin dodges the bump only by using host RPCs that already exist; a new host RPC is a wire change, `experimental_callHostRpc` included.

## CLI And Plugin API

- Every end-user feature must also be usable through the SDK and `bb` CLI; ship and document these surfaces with the UI.
- For changes to CLI commands/flags or user-facing configuration (env vars, `.bb/` workspace files, settings), update the discoverable surfaces listed in [docs/cli-guide-and-skill.md](docs/cli-guide-and-skill.md).
- New public plugin API members (`@get-bb/plugin-sdk/app` exports, `app.slots.*` methods, or `BbPluginApi` properties) require an `experimental_` prefix and an entry in [docs/api_to_audit.md](docs/api_to_audit.md) describing behavior, stabilization criteria, and the core callers that use the same path. Stabilization includes the audit, a project-wide rename, and removal of the entry.
- Plumbing only bb's own first-party plugins may call, and that is not meant to become public API, uses an `internal_DO_NOT_USE_` prefix instead of `experimental_`, with an entry in [docs/api_to_audit.md](docs/api_to_audit.md) that names its only callers.
- A plugin API that performs a core action must be the path core uses for that action. Extract core's implementation and route core's controls, shortcuts, and the API through it; never add a parallel plugin-only path. When several surfaces host the action, they share that implementation and one contract test table run against every surface. If core cannot use the API, it is not ready to ship.
- The Plugin Guide is the only plugin API documentation. Add new surfaces to `plugins/plugin-api-docs/src/surfaces.ts` with their SDK symbols.

## Data Access

- Use targeted `WHERE`/`JOIN` queries instead of loading all rows and filtering in JavaScript. Add indexes only when required by the query.
- Change Drizzle schemas and regenerate migrations/snapshots; never edit snapshot JSON manually.
- Never mock the database in tests. Use `createMigratedConnection()` from `@bb/db/testing`, a real SQLite database copied from a template built once by the real migrations. Call `migrate(db)` directly only when testing migrations or an on-disk database.

## UI

- Use sanctioned typography tokens instead of arbitrary `text-[Npx]` classes.
- Derive theme colors from `--canvas`/`--ink` or other derived tokens; never use achromatic `oklch(L 0 0)` literals. Mix opaque steps in `oklch` and translucent steps in `oklab`. See `apps/app/src/components/ui/theme.css` and `theme.test.ts`.
- Never make a scroll container a container-query container (`@container` or `container-type` with `overflow-*-auto`/`scroll`); Blink then lays out the whole scrolled subtree on every content change. Put the container on the scroller's content child. `scroll-container-queries.test.ts` enforces this.
- Never use CSS `@scope`; it causes severe WebKit style-recalculation costs. Confine styles with zero-specificity `:where(<roots>)` descendant and compound selector arms, as implemented in `packages/plugin-build/src/scope-plugin-utilities.ts`.
- Use the shared persistent responsive drawer for compact slide-out menus, pickers, popovers, and dialogs. Avoid modal primitives that add `inert` or `aria-hidden` to the app root. Start the transform before heavy content; realize content after two animation frames with a timeout fallback, then retain it. Verify representative drawers in iOS Simulator Safari and test app-root and deferred-realization behavior.

## Build And Test

- Use Turbo for builds, typechecks, and tests so upstream dependencies run first: `pnpm exec turbo run <task> --filter=@bb/<pkg>`. Use the package's actual name for other scopes. Bypass orchestration only for deliberate investigation; do not invoke package scripts or raw `tsc` routinely.
- Generated modules are gitignored: `packages/templates/src/generated/`, `packages/plugin-build/src/generated/`, `packages/plugin-sdk/bundled-types/`, and the bb-plugin-authoring skill's `references/*-api-index.md` (the SDK export lists, from `packages/plugin-sdk/scripts/api-index.mjs`). Never commit them or add a `--check` mode. New generated modules need Turbo tasks with explicit inputs, outputs, and consumer dependencies.
- If a plugin cannot resolve `@get-bb/plugin-sdk`, run `pnpm exec turbo run build:types --filter=@get-bb/plugin-sdk`.
- Test plausible failure modes; avoid trivial getters/setters and framework wiring. Pipe slow test output to a file and inspect it.
- Build Vitest projects with `sharedWorkerProjects` from `vitest.shared.ts`. Node tests share workers (`isolate: false`); DOM tests and files/helpers that mutate worker-global state receive isolated workers. Restore any global state a test changes.

## Issues, Pull Requests, And Debugging

- When filing issues, follow [docs/filing-issues.md](docs/filing-issues.md): reproduce first, check for duplicates, and include versions, copy-pasteable steps, verbatim expected/actual output, commit-permalink evidence, and what you ruled out. Add evidence to an existing issue when applicable.
- Use [.github/PULL_REQUEST_TEMPLATE.md](.github/PULL_REQUEST_TEMPLATE.md): root cause, change, verification that demonstrates the fix, and `Fixes #N` when applicable.
- End every agent-created issue and PR body with `> AGENT GENERATED`.
- Ground debugging in observed state: logs, database queries, server APIs, or CLI output. For dev ports, data directories, entity IDs, and the local QA launcher, see [docs/debugging-and-qa.md](docs/debugging-and-qa.md).
- Never tail the production bb connect gate (`bb-connect`) with `wrangler tail` or the dashboard's live logs. Attaching or detaching a tail resets its Durable Objects and drops every connected tunnel. Instead, query stored Workers Logs or the Cloudflare GraphQL Analytics API (`httpRequestsAdaptiveGroups`, `durableObjectsInvocationsAdaptiveGroups`), and reproduce with `wrangler tail --env staging` against `bb-connect-staging`.

## Fork Policy

This checkout is a personal fork of `get-bb/bb` that keeps pulling upstream: `origin` is the fork, `upstream` is `get-bb/bb`, and `main` tracks `origin/main`. Every change routes through this test, in order.

1. **Prefer a plugin.** If the change can live in a plugin — a built-in under `plugins/` or a local plugin directory, built against `@get-bb/plugin-sdk` and the component registry — build it there. New files are ours and never conflict on merge; see [docs/forkable-plugins.md](docs/forkable-plugins.md) for what a copyable plugin looks like.
2. **Cost the compatibility tax.** Estimate what keeping the change out of upstream files costs in bb core: new extension points, plugin SDK surface, refactors, plumbing to route core's own path through them.
3. **Edit the upstream file ourselves when that tax is about 300 lines or more.** If the compatibility-preserving route adds roughly 300 lines over editing the upstream file directly, edit the upstream file. Count only what it adds to files that already exist upstream, not the plugin's own new files. State the estimate and why the plugin route needed it in the commit message.

Edit an upstream file directly, at any size, when the plugin route cannot reach the surface at all; say which surface in the commit message.

Keep direct edits to upstream files surgical: change as few of them as the job allows, and leave existing structure, naming, and formatting alone so upstream diffs apply cleanly.

Files that are fork infrastructure rather than product — this file, [scripts/sync-fork-upstream.mjs](scripts/sync-fork-upstream.mjs), [scripts/fork-protocol.json](scripts/fork-protocol.json), [scripts/run-sync-fork-upstream.mjs](scripts/run-sync-fork-upstream.mjs), and [.github/workflows/fork-bb-app-release.yml](.github/workflows/fork-bb-app-release.yml) — are ours outright. The release workflow builds the `bb-app` tarball each push to `main` and attaches it to a `v<version>-fork.<short sha>` release, because a fork cannot publish to npm's `bb-app` and that tarball is what the homelab's nix pin installs. Product changes reach `main` through a pull request gated by the fork's `Plugin gate` check; the monorepo's `bb-fork-ship` command lands that PR, waits for the release, and lands the matching nix pin, so the release and pin are one operation rather than a hand edit. The sync automation runs `run-sync-fork-upstream.mjs`, which executes `origin/main`'s copy of `sync-fork-upstream.mjs`, so a script fix reaches the scheduled run by merging to `main` instead of by re-copying it into automation storage. The sync never replays the fork's protocol version: it drops the previous commit carrying a `Fork-Sync-Generated: protocol` trailer and generates a fresh one at the tip from upstream's own `protocol.ts`, contract test, `protocol-fingerprint.json` and `wire-fingerprint.ts` (`node scripts/sync-fork-upstream.mjs --write-protocol` writes the same files by hand). The fork's own share of those files comes from [scripts/fork-protocol.json](scripts/fork-protocol.json), never from the previous commit: its `protocolBumps` raise the generated version above `10_000 + upstream`, its `optionalFieldEntries` carry the fork's allowlist reasons into the generated contract test, and its `wireSurfaceExports` and `wireSurfaceProperties` are removed from the fingerprint's surface so it still hashes to upstream's recorded `sha256`. A wire change the fork makes itself therefore updates that overlay in the same commit, rather than editing a generated file the next sync overwrites. A conflict in those files takes upstream's side, a conflict in this file takes ours, and a conflict anywhere else escalates, because the fork edits that file and the merge is a real one. After pushing it disables every GitHub workflow that is not `.github/workflows/fork-*.yml`, since a fork inherits upstream's workflows enabled. The script's `--describe` prints the contract a run enforces, and every failure report carries the same lines, so an escalation checklist is derived from the code rather than restated in prose.

`AGENTS.md` is exempt from all of the above. This fork owns it: rewrite, cut, or contradict upstream guidance in it freely, and resolve a merge conflict in it by taking our version. Only code compatibility is a goal, never this file's.
