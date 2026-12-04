---
type: Requirements
title: "Durable agent sessions — requirements"
description: "Draft acceptance criteria for the hand-platform spike (zeropod + agent-sandbox on gaia), the run-loop spike, the resident Gleam brain, hands and their egress, per-turn volume-snapshot checkpoints and forks, pi session-format and RPC compatibility, the ported toolbelt, and bb as a client — none human-accepted and none built, so every entry is @draft and every program-checkable one is @unimplemented."
status: not_started
parent_plan: /durable-sessions.md
timestamp: 2026-12-02
related:
  - /durable-sessions.md
  - /pi-bb-bridge.md
---

# Durable agent sessions — requirements

Every entry is `@draft`: an agent drafted the statement. Every program-checkable
one is also `@unimplemented` — the machinery it describes does not exist.
Promotion is two human acts, in either order — drop `@draft` when the statement
is accepted, drop `@unimplemented` when the phase that makes it runnable lands.

Format: [`.agents/plans/REQUIREMENTS-FORMAT.md`](../REQUIREMENTS-FORMAT.md).

```gherkin
@technical @draft
Scenario: ~~01-postgres-storage-passes-conformance~~ — ~~a session's records live in Postgres with the harness's own invariants~~
  Retired: the run loop is built, not imported, so there is no upstream storage conformance suite to pass; the storage invariants are 02, 03, 20 and 21 (2026-12-02).
```

```gherkin
@technical @draft @unimplemented
Scenario: 02-a-turn-survives-the-brain-dying — an interrupted run continues in a replacement process
  Given a conversation whose turn is mid-model-request
  When the brain process is killed and a replacement opens the same storage
  Then the interrupted request is repeated and the partial answer is kept, marked aborted
  And the turn reaches its answer without replaying a tool call that is not replay-safe
```

```gherkin
@technical @draft @unimplemented
Scenario: 03-only-one-brain-writes — one process owns a storage at a time
  Given one brain process holding the write lease on a storage
  When a second brain process starts against the same storage
  Then the second neither runs a scheduler nor commits anything
  And when the first stops, a replacement acquires the lease and resumes the unfinished work
```

```gherkin
@technical @draft @unimplemented
Scenario: 04-agent-work-runs-away-from-the-brain — filesystem and shell work happens somewhere disposable
  Given a conversation whose tool needs a shell and files
  When that tool runs
  Then the command's filesystem is the hand's, and the brain's own files are unchanged
  And the hand carries no cluster credentials
  And a hand that dies mid-command surfaces a failure the model can act on rather than hanging
```

```gherkin
@functional @draft @unimplemented
Scenario: 05-an-idle-conversation-costs-no-compute — nothing runs between turns
  Given a conversation that changed files and has no work in flight
  When the configured idle period passes
  Then its environment holds no CPU and no memory for its work
  And its next input continues with the files and the running processes its last turn left behind
```

```gherkin
@technical @draft @unimplemented
Scenario: 08-a-ported-tool-runs-a-real-workload — the model-facing toolbelt works in the brain
  Given the ported tool set available to a conversation
  When a conversation asks for one of its operations
  Then the operation runs and its result reaches the model through the brain's tool surface
  And state the tool records is still visible to a later run after a brain restart
```

```gherkin
@technical @draft @unimplemented
Scenario: 09-a-guard-refuses-a-forbidden-command — policy survives the port
  Given a ported guard installed for the tool surface
  When a tool call matches its forbidden pattern
  Then the call is refused before it executes and the refusal is visible to the model
  And a permitted call is untouched
```

```gherkin
@functional @draft @unimplemented
Scenario: 10-a-conversation-appears-in-bb-as-a-thread — bb shows and steers a durable session
  Given a durable conversation and bb with the attaching provider enabled
  When a bb thread is opened for that conversation
  Then bb shows the conversation's transcript and current state
  And a message sent from bb reaches the conversation
  And closing the thread leaves the conversation running
```

```gherkin
@functional @draft @unimplemented
Scenario: 11-a-question-is-answered-once-from-any-client — a waiting agent is unblocked exactly once
  Given a conversation whose agent has asked a question and is waiting
  When the question is answered from bb
  Then the conversation continues with that answer and the answer is recorded
  And an answer arriving afterwards from another client does not resolve it again
```

```gherkin
@technical @draft @unimplemented
Scenario: 12-context-files-and-skills-load — instructions and skills reach the model the way pi delivers them
  Given a workspace containing AGENTS.md and a skill
  When a conversation in that workspace prepares a request
  Then the file's instructions and the skill's index entry appear in the request
  And the skill's full text is loaded only when the agent asks for it
  And the files found and their order match what pi discovers for the same workspace
```

```gherkin
@technical @draft @unimplemented
Scenario: 13-a-hand-is-hardened-by-default — a hand gets no more than it needs
  Given a conversation whose tool needs a shell and files
  When its hand is created
  Then the hand container runs as a non-root user, with no privilege escalation, every capability dropped and the runtime's default seccomp profile
  And it holds no service-account token, no model key, no forge credential and no storage DSN
  And its egress leaves only through Claw Patrol, which denies every name the hands tenant does not allow
  And a process in the hand that bypasses the egress sidecar reaches no address at all
  And only the brain can reach its daemon
```

```gherkin
@functional @draft @unimplemented
Scenario: 14-a-detached-conversation-stays-live — a conversation is still observable when no thread hosts it
  Given a durable conversation whose bb thread has been closed
  When the conversation runs a turn
  Then its current state and transcript are visible without sending it a message
  And reopening it as a thread shows that state without duplicated entries
```

```gherkin
@technical @draft
Scenario: ~~15-the-workspace-medium-is-proved-before-conversations-run-on-it~~ — ~~the share carries a real toolchain and real isolation, or the phase changes medium~~
  Retired: workspaces are Substrate durable dirs, not a shared mount; the gate before hands run is 27 (2026-12-02).
```

```gherkin
@technical @draft @unimplemented
Scenario: 16-one-conversation-cannot-write-another-s-workspace — a hand is the limit of what it can damage
  Given two conversations, each with its own hand
  When each conversation's hand writes its files
  Then neither hand can read or write the other's workspace
  And neither hand can reach the other's process or file services
  And the brain creates and deletes both hands without either one's cooperation
```

```gherkin
@technical @draft @unimplemented
Scenario: 17-work-leaves-the-sandbox-without-credentials-in-it — the role that publishes is not the role that ran the code
  Given a conversation whose workspace holds work to publish
  When a client asks for that work to become a branch on the remote
  Then the branch exists on the remote holding what the workspace held
  And the hand that produced it never held the push credential
  And the hand cannot push anywhere on its own initiative
```

```gherkin
@functional @draft @unimplemented
Scenario: 18-a-thread-branches-from-an-earlier-turn — a user can branch a conversation from an earlier turn, with that turn's conversation and files
  Given a conversation that has completed several turns
  When a user branches it from an earlier turn
  Then the branch carries the conversation up to that turn and none of the turns after it
  And its files are the ones that existed at the end of that turn
  And the conversation it was branched from keeps its own future, unchanged
```

```gherkin
@technical @draft @unimplemented
Scenario: 19-a-checkpoint-names-both-halves — one id names a turn's transcript point and its workspace snapshot, and a fork naming it starts both there
  Given a conversation with completed turns
  When a turn ends
  Then a snapshot of the hand's workspace volume is taken under one id that resolves to that turn's transcript point and that snapshot
  And the id still resolves after a brain restart
  And a fork naming it starts a conversation at that point and a new hand on a volume restored from that snapshot, with no processes running
  And a fork naming an id with no snapshot is refused rather than started at the latest turn
```

```gherkin
@technical @draft @unimplemented
Scenario: 20-a-retried-submit-is-the-same-submission — one input runs once however many times a client retries it
  Given a conversation and an input submitted with a client request id
  When a client submits that input again with the same request id
  Then it receives the submission the first call admitted, with the same id
  And no second turn starts for it
  And the same answer comes from a brain process that opened the storage after the first call
  And an input carrying a different request id is admitted as its own turn
```

```gherkin
@technical @draft @unimplemented
Scenario: 21-a-reader-sees-committed-state-and-resumes-without-gaps — a watcher never repeats or skips an entry, across a reconnect
  Given a conversation whose run is writing entries
  When a client watches it and its connection is dropped and re-established from its last cursor
  Then every entry it was shown had already been committed
  And after reconnecting it receives each later entry exactly once, in commit order
  And no entry is skipped and none is delivered twice
```

```gherkin
@technical @draft @unimplemented
Scenario: 22-a-replay-safe-tool-runs-again-after-a-crash — the replay classification decides what a restart repeats
  Given a run whose tool call is interrupted by the brain dying
  When a replacement process resumes the run
  Then a call declared safe to replay runs again and the turn continues
  And a call not declared safe ends with an interrupted result instead of running twice
```

```gherkin
@technical @draft @unimplemented
Scenario: 23-a-conversation-exports-as-a-pi-session — pi reads what the brain wrote
  Given a conversation with turns, a tool call and a branch
  When it is exported as a session file
  Then pi opens that file and shows the same messages, tool results and tree
  And re-importing the export yields the same entries with the same ids and parents
```

```gherkin
@technical @draft @unimplemented
Scenario: 24-a-pi-session-continues-in-the-brain — an existing pi session becomes a conversation
  Given a session file written by pi, with tool calls and a compaction
  When it is imported into the brain
  Then a conversation exists whose entries are the file's entries, ids and parents kept
  And its next input continues from the file's current leaf with the same context pi would build
```

```gherkin
@technical @draft @unimplemented
Scenario: 25-a-client-speaks-pi-rpc — the brain answers pi's RPC vocabulary for one conversation per connection
  Given a client connected to one conversation's RPC socket
  When it sends prompt, steer, follow-up, abort, state and message commands as pi's RPC mode defines them
  Then each command gets the response pi's RPC mode gives, correlated by its id
  And the session events it receives are the ones pi emits for the same run
  And a question a tool asks arrives as an extension-UI request and its response resolves it
```

```gherkin
@technical @draft @unimplemented
Scenario: 26-streamed-output-is-visible-while-it-arrives — a watcher sees the answer as it is written, and the committed entry after
  Given a client watching a conversation whose model is mid-answer
  When the model streams text and a tool streams output
  Then the client receives each chunk while the turn is still running
  And once the entry commits, a client reconnecting from its cursor sees the committed entry and none of the chunks
```

```gherkin
@technical @draft
Scenario: ~~27-substrate-runs-on-gaia~~ — ~~the hand platform is proved before any conversation uses it~~
  Retired: hands are agent-sandbox Sandboxes under the zeropod runtime, not Agent Substrate Actors; the platform gate is 31–34 (2026-12-02).
```

```gherkin
@technical @draft @unimplemented
Scenario: 28-a-deploy-does-not-strand-an-in-flight-turn — new brain code meets old in-flight state
  Given a conversation whose turn is in flight under one version of the brain
  When a brain with a changed task shape replaces it
  Then the turn either continues or is parked with a reason a client can see
  And it never crashes the brain or silently restarts from the beginning
```

```gherkin
@technical @draft @unimplemented
Scenario: 29-a-turn-that-keeps-failing-is-stopped — a crash loop ends with a reason, not a restart storm
  Given a turn whose work kills the brain or fails every time it runs
  When it has been restarted the configured number of times
  Then it ends as failed with the restart count and last error recorded
  And the brain keeps serving every other conversation
  And input queued behind it waits for a client rather than running into the same failure
```

```gherkin
@technical @draft @unimplemented
Scenario: 30-a-background-process-reports-back — a long-running command outlives its tool call and returns to the conversation
  Given a conversation whose tool starts a process in the background
  When the tool call returns and the process later exits
  Then the conversation receives the exit status and its output's tail as a new entry
  And the hand is neither put to sleep nor made cold while that process is running
```

```gherkin
@technical @draft @unimplemented
Scenario: 31-the-hand-platform-installs-on-a-nix-managed-node — zeropod and agent-sandbox run on gaia without fighting nix
  Given a gaia node whose containerd config template is owned by its nix configuration
  When the node's nix configuration adds the zeropod runtime and the cluster gets agent-sandbox and zeropod's manager
  Then a Sandbox from the hand template starts under the zeropod runtime class on that node
  And the node's existing runtime classes and workloads run as they did before the change
  And nothing inside the cluster edits the node's containerd config or restarts k3s
```

```gherkin
@technical @draft @unimplemented
Scenario: 32-an-idle-hand-sleeps-and-wakes-with-its-processes — a sleeping hand costs no CPU and comes back as it was, in under a second
  Given a hand with an egress sidecar, running a shell and a background process that counts, with a file it wrote
  When it has had no connection to its daemon for its scale-down duration and the brain then connects
  Then while it slept its container's processes were checkpointed and used no CPU
  And after the connection the counter continues from where it stopped, and the shell and the file are as they were
  And the daemon's first response arrives within one second of the connection
  And neither its readiness probe nor its sidecar's traffic woke it while it slept
  And its route out through the sidecar works after the wake
  And a hand with an open connection streaming a process's output is not checkpointed
  And the probe's attestation records each case and the measured checkpoint and restore latencies
```

```gherkin
@technical @draft @unimplemented
Scenario: 33-a-cold-hand-comes-back-with-its-files — a suspended Sandbox keeps its workspace and nothing else
  Given a hand whose workspace holds files
  When its Sandbox is set Suspended and later Running
  Then while suspended no pod exists for it and its workspace volume remains
  And after resuming, its daemon serves the same workspace files
  And the probe's attestation records the time from Running to the daemon's first response
```

```gherkin
@technical @draft @unimplemented
Scenario: 34-a-workspace-snapshot-seeds-a-new-hand — a volume snapshot is a fork's starting point
  Given a hand whose workspace volume holds a file
  When a snapshot of that volume is taken and a second Sandbox is created on a volume restored from it
  Then the second hand sees the file as it was at the snapshot
  And writes the first hand makes after the snapshot do not appear in the second
  And the probe's attestation records the snapshot time and the restore time for a workspace the size of a monorepo checkout
```

```gherkin
@technical @draft
Scenario: ~~35-a-shell-command-is-a-script-the-model-can-fix-and-rerun~~ — ~~the shell tool runs scripts, not command lines~~
  Retired: bash_script is tried in pi first by its own plan; the durable brain adopts it only if that trial keeps it, as bash-script-tool/07 (2026-12-02).
```

## Requirement → phase

| Phase | Requirements |
|---|---|
| DU0 — Spike: the hand platform | 31-the-hand-platform-installs-on-a-nix-managed-node, 32-an-idle-hand-sleeps-and-wakes-with-its-processes, 33-a-cold-hand-comes-back-with-its-files, 34-a-workspace-snapshot-seeds-a-new-hand |
| DU1 — Spike: the run loop | 02-a-turn-survives-the-brain-dying, 03-only-one-brain-writes, 20-a-retried-submit-is-the-same-submission, 21-a-reader-sees-committed-state-and-resumes-without-gaps, 22-a-replay-safe-tool-runs-again-after-a-crash, 23-a-conversation-exports-as-a-pi-session, 26-streamed-output-is-visible-while-it-arrives |
| DU2 — Hands | 04-agent-work-runs-away-from-the-brain, 13-a-hand-is-hardened-by-default, 16-one-conversation-cannot-write-another-s-workspace, 30-a-background-process-reports-back |
| DU3 — The brain service | 12-context-files-and-skills-load, 24-a-pi-session-continues-in-the-brain, 25-a-client-speaks-pi-rpc, 28-a-deploy-does-not-strand-an-in-flight-turn, 29-a-turn-that-keeps-failing-is-stopped |
| DU4 — Workspaces and checkpoints | 05-an-idle-conversation-costs-no-compute, 17-work-leaves-the-sandbox-without-credentials-in-it, 19-a-checkpoint-names-both-halves |
| DU5 — Toolbelt | 08-a-ported-tool-runs-a-real-workload, 09-a-guard-refuses-a-forbidden-command |
| DU6 — bb as the client | 10-a-conversation-appears-in-bb-as-a-thread, 11-a-question-is-answered-once-from-any-client, 14-a-detached-conversation-stays-live, 18-a-thread-branches-from-an-earlier-turn |

DU7 is parked and verifies nothing of its own: a terminal client would exercise
the same scenarios DU6 does.
