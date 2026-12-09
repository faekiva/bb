---
name: thinking-traces
description: Keep every thinking trace in the bb timeline open, or fold them all, with Ctrl+T.
---

# Thinking traces

The Thinking Traces plugin controls whether the thinking traces in a thread's
timeline are open or folded. It is on by default in bb.

## Commands

- `Ctrl+T` folds every thinking trace, or opens every one again. Rebind it in
  Settings → Keyboard, or with
  `bb settings keyboard set plugin:thinking-traces/toggle <shortcut>`, and clear
  the binding with `... toggle disabled`.
- The thread menu shows **Fold thinking traces** or **Show thinking traces
  open**.
- The command palette lists **Thinking traces: show open or fold**.

## Settings

| Key             | Default | Effect                                           |
| --------------- | ------- | ------------------------------------------------ |
| `openByDefault` | `true`  | Open every thinking trace instead of folding it. |

Set it with `bb plugin config thinking-traces set openByDefault false`, or from
Settings → Plugins → Thinking Traces. Every open window follows the change at
once, and the choice is stored on the bb server, not per device.

## Behavior

- A trace opens as it streams and stays open after its turn ends.
- A trace you toggle by hand keeps your choice until the mode flips.
- A trace inside a collapsed work group is left folded with its group.

## When it does nothing

The plugin reads bb's timeline markup. If a bb release changes the row id
attribute, the `op:reasoning` row id, or the row's `aria-expanded` toggle, the
plugin stops affecting the timeline and reports no error. The command and the
setting still exist; they simply have nothing to act on.
