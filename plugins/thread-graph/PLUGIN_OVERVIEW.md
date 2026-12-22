See your conversations the way a git client shows commits: every thread is a node, and linked threads are drawn together as one branch.

## What you get

- **Thread graph** in the sidebar lists your branches, the one with the newest thread first, with a line for every link between threads.
- Four kinds of link join threads: handoffs, child threads, forks, and `@` mentions of one thread in another. Each has its own line style, shown in the legend.
- Filter by title, project, or branches that still have open threads. **Unlinked threads** adds the threads that have no links.
- **Show in graph** in a thread's menu opens the branch that thread belongs to.
- The **Graph** tab in a thread's side panel shows the current thread's branch beside the conversation.
- Right-click a thread (long-press on a phone) to open it in a split, continue it in a new thread, copy its link, rename it, archive it, or archive the open threads it leads back to. An archived thread offers **Restore**, which unarchives it and restores its environment if that is gone. An open thread whose environment is gone offers **Restore environment**.
- Right-click a branch's heading to archive every open thread in it.
- `bb thread-graph list` and `bb thread-graph show <thread-id>` print the same branches in the terminal, with `--json` for scripts.

## How it works

The plugin reads your thread list for parents, forks and handoffs, and your prompt history for mentions. Threads joined by any chain of links form one branch. When two threads are linked in more than one way, the graph draws one line, preferring handoff, then child, fork, and mention. The graph refreshes when threads are created, change state, are archived, or are deleted. Threads change only when you pick an action from a menu.

## Limits

- **Archive earlier threads** leaves out the parents of the thread you chose, because archiving a parent also archives its children.
- **Continue in new thread** does not replace text you already have on the New thread screen.
- Only thread mentions picked from the `@` menu count. A thread id typed as plain text is ignored, except in a prompt that starts with `Continue from @thread:<id>`.
- bb's prompt history leaves out prompts sent by agents and the first prompt of a child thread, so mentions there are not drawn.
- Hidden and deleted threads are left out. Archived threads are dimmed.
