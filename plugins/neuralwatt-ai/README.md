# Neuralwatt AI

Registers the `neuralwatt` AI service, which writes thread titles (branch names
follow the title) and commit messages with a Neuralwatt model over its
OpenAI-compatible API at `https://api.neuralwatt.com/v1/chat/completions`.

`nw-flash` is a reasoning model, so the request pins `reasoning_effort: "none"`
and caps output at 64 tokens: a title needs about ten, and thinking would spend
the task's eight-second budget.

## Configuration

The service reads its configuration from the environment of the process bb
runs in, so the key lives wherever the operator starts bb:

| Variable | Meaning |
| --- | --- |
| `NEURALWATT_API_KEY` | Required. Bearer key for `api.neuralwatt.com`. |
| `NEURALWATT_MODEL` | Optional. Defaults to `nw-flash`. |

Without the key the service reports not ready, Automatic skips it, and titles
fall back to the start of the prompt.

## Choosing it

```
bb settings ai-services set thread-title neuralwatt
bb settings ai-services set commit-message neuralwatt
bb settings ai-services set thread-title automatic   # back to Automatic
bb settings ai-services test thread-title
```

Thread regeneration runs through the same task, so
`bb thread regenerate-title --self` renames a thread with the same model.

## What crosses the boundary

The text of the thread's first prompt for a title, the changed files with a diff
excerpt for a commit message. Nothing else leaves the machine, and no recording:
the service declares no transcription.
