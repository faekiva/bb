Edit a plan's acceptance criteria in the thread that is working on them.

## What you get

- A **Requirements** row under the thread header, above the conversation. It lists every `requirements.md` this thread's agent read, edited, or touched through a shell command, most recently touched first, and keeps up as the turn runs.
- Expand the row and the file opens **structured**: one block per acceptance criterion, carrying its id number, slug, kind and state tags, the statement, and its Given/When/Then lines. Prose the editor does not model — frontmatter, the intro, the check notes under entries, the provenance block — stays visible as a collapsed **read-only** section labelled with its line count, so nothing is hidden or dropped. A chip per file shows which have unsaved changes.
- **Add entry** mints the plan's next free append-only id (`<plan-slug>/13-a-new-thing`), takes the kind (`@functional` / `@technical` / `@process`) and the independent state flags (`@draft`, `@unimplemented`) from the closed vocabulary, and writes a correctly fenced scenario after the last entry, matching the file's own fence, tag line and indentation so the diff stays small.
- **Edit** changes the slug label, the tags or the step text in place; the entry's number never moves and untouched steps keep the lines they were written on. **Retire** asks for a reason and then strikes the id and the statement through — the repo's own retirement marker, because ids are append-only and a retired entry is never deleted or renumbered.
- **Edit raw markdown** is the secondary mode: the whole file in a textarea, with the same save behaviour. A file that is outside the entry format opens raw and names the line it could not parse, and switching back to structured warns instead of guessing at the markdown.
- **Save** writes the file, `Cmd+S`/`Ctrl+S` included, from either mode. If the agent (or another editor) changed the file since you opened it, Save stops and offers **Reload** or **Overwrite** instead of discarding one side silently.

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
