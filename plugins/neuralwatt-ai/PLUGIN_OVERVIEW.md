Thread titles and commit messages written by a Neuralwatt model, on this
machine's own Neuralwatt API key instead of a hosted service.

## What you get

- A `neuralwatt` AI service for thread titles (branch names follow the title) and commit messages.
- The model is `nw-flash` unless `NEURALWATT_MODEL` names another one.
- Automatic tries bb cloud first, then other compatible registered services by plugin id and service id in lexicographic order.

## How it works

When a task uses this service, bb sends the prompt to `api.neuralwatt.com` with the key from the environment bb runs in, and returns the model's text. Requests pin `reasoning_effort: "none"` and 64 output tokens, because a title is short and the task gives up after eight seconds.

## For agents

Readiness, the missing-key message, and each task's selection are visible with `bb settings ai-services show`. Pick the service for a task with `bb settings ai-services set <task> neuralwatt`, put it back with `bb settings ai-services set <task> automatic`, and run a sample with `bb settings ai-services test thread-title`.

## Requirements

`NEURALWATT_API_KEY` in the environment of the process bb runs in, and network access to `api.neuralwatt.com`.
