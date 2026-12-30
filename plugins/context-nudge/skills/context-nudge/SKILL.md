---
name: context-nudge
description: "Remind an agent, inside its own thread, when its context window is filling up, and how to hand off in bb."
---

# Context nudge

The plugin reads each thread's recorded context window usage and, when a
thread crosses a band of its ladder, sends the agent an **agent-only** message
that says how full the window is, what to do about it, and the exact `bb thread
spawn` command that starts the continuing thread. Agent-only means the model
reads it while prompt history, thread titles, and the user's view of the
conversation leave it out.

The reminder states the usage in percent and in tokens and asks for one of
three things, by where the band sits in the ladder:

- the first band asks the agent to keep a handoff in mind;
- a middle band asks it to write the handoff down — goal, plan, decisions, and
  the exact next step — in one place only: either as the first message of the
  continuing thread, or in a notes file the prompt points to, not both;
- the last band asks it to hand off now instead of starting anything new.

A one-band ladder always asks for the handoff. A two-band ladder gets the
warning and the handoff.

## Handing off in bb

bb continues work in a new thread, not by growing this one. The reminder
carries the command for the thread it was sent to, in the shape bb's own guide
documents:

```bash
bb thread spawn --provider <id> --model <model> \
  --reasoning-level <level> --environment <env> \
  [--parent-thread <parent>] [--section <section>] \
  --prompt "Continue from @thread:<this-thread> ..."
```

- `--environment` reuses this thread's workspace, so the new agent finds the
  checkout, branch, and notes where they were left.
- `--parent-thread` copies this thread's parent, so a handoff of a child stays
  a sibling and a handoff of a root thread stays a root thread. The command in
  the reminder omits the flag for a root thread.
- `--provider`, `--model`, and `--reasoning-level` keep the same agent and
  execution settings. The reminder fills them from the thread's resolved
  execution options; if bb cannot resolve them, it omits the model flags and
  the spawn falls back to the project defaults. Add `--parent-notifications`
  from `bb thread show --self --json` when it matters. The app's **Hand off to
  new thread** control in the follow-up model picker does the same thing for a
  user.
- The prompt carries the notes or a short pointer to the notes file, plus the
  `@thread:` reference, so the new thread can open this one (`bb thread log
  <id>`) for anything the notes left out. `@thread:` is a label and a link,
  not a copy of the transcript.

To stay in this thread with a smaller window instead, run `bb thread compact
--self` once the thread is idle (the same structured `/compact` turn the
composer sends), or `bb thread clear --self` to start a fresh provider
conversation in place. Compacting twice in a row is usually worse than handing
off: each compaction loses detail and pays for the summary.

## When it fires

- The ladder defaults to `20,40,60`: percentages of the context window **used**,
  not remaining. Change it in Settings → Installed plugins → Context nudge, or
  with `bb plugin config context-nudge set bands 15,30,50`.
- Each band fires once per context. A compaction, a context clear, or any drop
  of 15 percentage points or more rewinds the ladder, so a thread that refills
  hears the reminders again.
- A running thread is steered into (it never waits for the turn to end). An
  idle, visible thread is woken with a turn, unless the user already has a
  message queued for it. A hidden (background) thread is only ever steered.
- Checks for one thread are serialized, so an event and an idle transition
  arriving together cannot send the same band twice.
- Threads whose provider reports no context usage are left alone, as are
  archived and deleted threads.

## CLI

- `bb context-nudge status [thread-id] [--json]`: usage, ladder, which bands
  were already sent, the handoff command for the thread, and whether a reminder
  is owed now.
- `bb context-nudge send [thread-id] [--json]`: deliver a reminder immediately,
  ignoring the ladder, and record the band it covered.
- `bb context-nudge bands [--json]`: print the configured ladder.

## Settings

- `enabled`: off stops every reminder in every thread and keeps the per-thread
  state.
- `bands`: the ladder, ascending and comma-separated, each between 1 and 99.
