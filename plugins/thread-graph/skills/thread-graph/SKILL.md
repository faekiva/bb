---
name: thread-graph
description: Find which bb threads belong together, such as the handoffs, child threads, forks and mentions around a thread, with the bb thread-graph command.
---

# Thread graph

The Thread Graph plugin groups threads into branches. Two threads are in the
same branch when one is a child, handoff or fork of the other, or when a prompt
in one mentions the other, directly or through other threads.

## Commands

- `bb thread-graph list` prints branches, the most recently active first:
  id, thread count, open count, last activity and title. Narrow it with `--text <title>`,
  `--project <id-or-name>` and `--open` (only branches with a thread that is not
  archived). `--limit` defaults to 20.
- `bb thread-graph list --about <text>` finds branches by meaning, the closest
  first, and names the closest thread in each. Use it when you know the subject
  but not the title. It takes a few seconds, combines with the other options,
  finds only Pi threads, and needs the Semantic search plugin.
- `bb thread-graph show <thread-id>` prints the branch that contains a thread,
  newest thread first, with each thread's creation time, last activity, state and what it continues, is a
  child of, is a fork of, or mentions. `--limit` defaults to 50.

Both accept `--json`. A branch's id is the id of its oldest thread. In the JSON,
a link goes `from` the earlier context `to` the thread that uses it, and `kind`
is `handoff`, `child`, `fork` or `mention`.

`lastActiveAt` is when a thread last started or finished work; reading, renaming
or archiving it does not count. A running thread prints `last active now`, and
its `lastActiveAt` is when that run started. In `list --json`, `newestThread` is
the last one created and `freshestThread` the most recently active, so to find
where work in a branch left off, use `freshestThread`. With `--about`, `matches`
lists the threads found in the branch as `threadId`, `title` and `similarity`
(0 to 1), closest first.

In the app, open **Thread graph** in the sidebar, choose **Show in graph** in a
thread's menu, or open the **Graph** tab in a thread's side panel.

The first command after the plugin is installed waits while it reads the whole
prompt history for mentions, which can take a minute or more. The links it finds
are saved, so later commands read only new prompts.

## Acting on a branch

The graph's right-click menus have CLI equivalents. Take thread ids and their
archived state from `bb thread-graph show <thread-id> --json`, then use
`bb thread archive`, `bb thread unarchive` and
`bb thread restore-environment`. One archive can archive related threads too;
`bb thread archive --json` lists all of them in `archivedThreadIds`.

## Behavior

- Two threads linked in several ways get one link, preferring handoff, then
  child, fork, and mention.
- `list` leaves out threads with no links, with `--about` too; `show` accepts
  them. `bb thread search <query> --semantic` searches all threads.
- A thread id typed as plain text is not a mention, except in a prompt that
  starts with `Continue from @thread:<id>`.
- Prompt history leaves out prompts sent by agents and the first prompt of a
  child thread, so mentions there are missing.
- A mention stays in the graph after it is edited out of a message.
- Hidden and deleted threads are left out.
