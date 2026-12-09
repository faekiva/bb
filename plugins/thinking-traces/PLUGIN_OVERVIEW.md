Keep an agent's thinking in view: every thinking trace in the timeline stays open, including traces that finished streaming, and one switch folds them all again.

## What you get

- Thinking traces open by themselves as they arrive and stay open after the turn ends, for every provider that sends reasoning text to bb.
- `Ctrl+T` folds them all, and `Ctrl+T` again opens them again. The same row is in the thread menu (**Fold thinking traces** / **Show thinking traces open**) and in the command palette as **Thinking traces: show open or fold**.
- The choice is saved on your bb server, so every window and device follows it. It also appears in Settings → Plugins → Thinking Traces as **Show thinking traces open**, and `bb plugin config thinking-traces set openByDefault false` sets the same value from the CLI.
- A trace you open or close by hand stays as you set it until the switch flips again.

## How it works

bb expands the newest thinking trace while it streams and folds it once the turn moves on. The plugin runs in the open app, reads the thread timeline's row ids (`op:reasoning`), and clicks a trace's own disclosure toggle when it does not match the mode. It looks again when the timeline changes and when the mode changes. The mode is one boolean in bb's plugin settings; changes are broadcast to every open window.

## Limits

- The plugin depends on bb's timeline markup: the `data-timeline-row-id` attribute, row ids containing `op:reasoning`, and the row's `aria-expanded` toggle. A bb release that renames them turns the plugin into a no-op without an error.
- A thinking trace folded inside a collapsed work group is not opened; the group stays as bb folded it. Flat finished turns, which `bb settings completed-turns <provider> flat` sets, keep traces at the top level.
