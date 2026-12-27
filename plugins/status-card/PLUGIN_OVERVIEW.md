Shows what an agent changed, what the change was for, and whether anyone checked that it worked, as a card in the reply.

## What you get

A fenced code block with the language `status-card` becomes a card:

````
```status-card
Change: Reload now loads the new page hidden, then swaps it in
Goal: No more white flashes on the 8" screen
Verified: No. Clean in a local test; haven't watched the real screen
```
````

- The verified row is green for **Yes** and amber for **No**.
- The card fills in while the reply streams.
- Values are Markdown, so links and `code` work.

## Limits

- A block without all three fields, or whose `Verified` line doesn't start with Yes or No, stays a normal code block.
- The plugin only draws the card. It doesn't tell agents to write one and doesn't limit the length of the fields.
