---
name: requirements-inline
description: "Read and edit the requirements.md files a thread's agent touched, with a version check, through the bb requirements command."
---

# Requirements inline

A plan's `requirements.md` is often edited by the user while an agent is still
working on it. The plugin lists the ones this thread's agent read or edited and
shows an editor for them under the thread header; the same work is scriptable.

## Commands

```sh
bb requirements list --thread <thread-id> [--json]
bb requirements save --thread <thread-id> --path <path> --content <text> [--expect <sha256>|none]
```

`--path` is exactly what `list` printed, relative to the thread's workspace.
`--content-stdin` reads the content from stdin, which is the practical form for
anything longer than a line.

## Writing safely

Every save carries the SHA-256 the file had when you read it. When the file
changed since then, the command exits 1 and prints the version now on disk
instead of overwriting: read the file again, reapply your change, and save with
the new `--expect`. `--expect none` skips the check, so use it only when the
file cannot have changed — never to get past a conflict.

Never edit a `requirements.md` while the user is editing it in the thread
header. Read, edit, and save in one short step; when the user is faster, the
save reports the conflict rather than losing their text.
