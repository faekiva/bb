Tell an agent, in its own thread, that its context window is filling up and that it should be looking for a place to hand the work off. You do not have to remember to say it, and the reminder does not clutter the conversation: it is delivered to the model only.

## What you get

- A reminder when a thread's context usage crosses 20% of the window, another at 40%, and a last one at 60%.
- Escalating wording: keep a handoff in mind, then write the handoff down, then hand off now.
- Delivery into a running turn, so the agent hears it while it still has room to act.
- An idle thread is woken to hear the reminder, unless you already queued a message for it. Background threads are only reminded while they run.
- A per-thread record of which bands were already sent, kept across restarts.
- `bb context-nudge` commands, so you and agents can inspect and trigger the reminder.

## How it works

The plugin reads the context usage bb already records for each thread, as `bb thread context` shows it: the provider's token count against its window size. Percentages are of the window **used**, which is the number every bb surface shows, so 20% means a thread is one fifth of the way through its window and 60% means it is most of the way there.

A reminder is an agent-only message: the model sees it, and prompt history, thread titles, and your own view of the conversation leave it out. It arrives as a steer while the agent is working, and as a short turn when the thread is idle, so a thread that stopped just past a band still hears about it.

The reminder names the handoff itself, as the `bb thread spawn` command for the thread it fired in: the same provider, model and reasoning level, the same environment so the new thread shares the workspace, this thread's parent and section so a child's handoff stays a sibling and a root thread's handoff stays a root, and a prompt that starts with `Continue from @thread:<thread-id>`. The last band also points at `bb thread compact --self` for staying in the thread with a smaller window. `bb context-nudge status <thread-id>` prints that command for any thread.

Each band is announced once per context. Checks for a thread are serialized, so overlapping event and idle triggers cannot deliver the same band twice. A compaction, a context clear, or any drop of 15 percentage points rewinds the ladder, so a thread that refills after compacting hears the reminders again. Threads whose provider reports no usage are left alone.

## Settings

- `Ladder`: percentages of the context window used that trigger a reminder, ascending and comma-separated. The default is `20,40,60`.
- `Send context reminders`: turn every reminder off without losing the per-thread state.

## CLI

- `bb context-nudge status [thread-id] [--json]`: usage, ladder, bands already sent, and whether a reminder is owed.
- `bb context-nudge send [thread-id] [--json]`: deliver a reminder now, ignoring the ladder.
- `bb context-nudge bands [--json]`: print the configured ladder.

The same reminder text is available to agents as the `context-nudge` skill.

The default ladder is calibrated to how threads actually run: across live threads the median thread finishes around 15% of a one-million-token window, and roughly two in five pass 20%. A reminder at "20% left" would never fire on those threads. Raise the bands if your providers report smaller windows, where the same work fills a bigger share of the context.
