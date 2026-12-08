import { useCallback, useState } from "react";
import type { PrAction, PrActionOutput, PrEntry } from "./types.js";

export interface PrActionsProps {
  entry: PrEntry;
  press: (itemId: string, action: PrAction) => Promise<PrActionOutput>;
}

export function PrActions({ entry, press }: PrActionsProps) {
  const [busy, setBusy] = useState<PrAction | null>(null);
  const [started, setStarted] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const act = useCallback(
    (action: PrAction) => {
      setBusy(action);
      setFailure(null);
      void press(entry.itemId, action).then(
        (result) => {
          setBusy(null);
          setStarted(`Started child thread ${result.childThreadId}`);
        },
        (error: unknown) => {
          setBusy(null);
          setFailure(error instanceof Error ? error.message : String(error));
        },
      );
    },
    [entry.itemId, press],
  );

  return (
    <div className="flex flex-col gap-1" data-pr-actions={entry.itemId}>
      <div className="flex flex-wrap items-center gap-1.5">
        {entry.actions.map((action) => (
          <button
            key={action.action}
            type="button"
            data-pr-action={action.action}
            title={action.hint}
            disabled={!action.enabled || busy !== null}
            onClick={() => {
              act(action.action);
            }}
            className="inline-flex items-center gap-1 rounded-md border border-border-hairline px-2 py-1 text-xs text-foreground transition-colors hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60"
          >
            {busy === action.action ? "Starting…" : action.label}
          </button>
        ))}
      </div>
      {started === null ? null : (
        <p role="status" data-pr-started className="text-2xs text-muted-foreground">
          {started}
        </p>
      )}
      {failure === null ? null : (
        <p role="alert" data-pr-failure className="text-2xs text-destructive">
          {failure}
        </p>
      )}
    </div>
  );
}
