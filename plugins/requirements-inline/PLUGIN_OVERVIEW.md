Edit a plan's acceptance criteria in the thread that is working on them.

## What you get

- A **Requirements** row under the thread header, above the conversation. It lists every `requirements.md` this thread's agent read, edited, or touched through a shell command, most recently touched first, and keeps up as the turn runs.
- Expand the row to edit one file at a time in a plain Markdown editor, the same source the agent and your editor see. A chip per file shows which have unsaved changes.
- **Save** writes the file, `Cmd+S`/`Ctrl+S` included. If the agent (or another editor) changed the file since you opened it, Save stops and offers **Reload** or **Overwrite** instead of discarding one side silently.

## How it works

The plugin reads the thread's own event log for file reads and edits, so it lists files this thread's agent actually touched, and only inside the thread's workspace. Files outside that workspace are ignored rather than read from disk.

Writes that go through a shell command rather than the agent's edit tools are caught too, three ways: a command that names a `requirements.md` path is matched (resolved against the command's own directory), every known file's SHA-256 is compared between reads so content that moved without any matching event still shows as edited, and a `requirements.md` the plugin has never seen is adopted only when something changed it during the thread — its mtime is newer than the thread's first event, or its bytes differ from the ones the plugin first recorded. A file that merely exists in the workspace is never listed.

Saving is a version-checked write: the plugin compares the file's SHA-256 with the one it opened, so a concurrent agent write is reported as a conflict.

The row disappears when the thread has touched no `requirements.md`, and files are capped at 12 per thread, most recent first.

## For agents

The `bb requirements` command does the same work headless. `list` prints the
files for a thread, and `save` writes one back with the same version check,
exiting 1 and printing the disk version when the file moved.

```sh
bb requirements list --thread THREAD_ID [--json]
bb requirements save --thread THREAD_ID --path PATH --content-stdin --expect SHA256
```
