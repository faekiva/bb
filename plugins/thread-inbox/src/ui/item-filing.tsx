import { Icon } from "@/components/ui/icon";
import { useCallback, useState } from "react";
import { filedNotice, filingButton, filingFailure } from "./filing.js";
import type { FilingActions } from "./use-filing.js";
import type { InboxItem } from "./types.js";

export interface ItemFilingProps {
  item: InboxItem;
  actions: FilingActions;
}

export function ItemFiling({ item, actions }: ItemFilingProps) {
  const destination = actions.destinationFor(item.id);
  const button = filingButton(destination);
  const [busy, setBusy] = useState(false);
  const [filed, setFiled] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const press = useCallback(() => {
    if (destination === undefined || destination.kind === "unavailable") {
      return;
    }
    setBusy(true);
    setFailure(null);
    void actions.file(item.id, destination).then(
      (result) => {
        setBusy(false);
        setFiled(filedNotice(result));
      },
      (error: unknown) => {
        setBusy(false);
        setFailure(filingFailure(error));
      },
    );
  }, [actions, destination, item.id]);

  return (
    <div className="mt-2 flex flex-col gap-1" data-item-filing={item.id}>
      <button
        type="button"
        data-file-it={destination?.kind ?? "unknown"}
        title={button.reason ?? undefined}
        disabled={!button.enabled || busy}
        onClick={press}
        className="inline-flex w-fit items-center gap-1.5 rounded-md border border-border-hairline px-2 py-1 text-xs text-foreground transition-colors hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60"
      >
        <Icon name="Send" aria-hidden="true" className="size-3" />
        {button.label}
        {button.destination === null ? null : (
          <>
            <span aria-hidden="true">→</span>
            <span
              data-filing-destination
              className="max-w-64 truncate text-muted-foreground"
            >
              {button.destination}
            </span>
          </>
        )}
      </button>
      {button.reason === null ? null : (
        <p
          data-filing-reason
          className="text-2xs leading-4 text-subtle-foreground"
        >
          {button.reason}
        </p>
      )}
      {filed === null ? null : (
        <p
          role="status"
          data-filing-filed
          className="text-2xs text-muted-foreground"
        >
          {filed}
        </p>
      )}
      {failure === null ? null : (
        <p role="alert" data-filing-failure className="text-2xs text-destructive">
          {failure}
        </p>
      )}
    </div>
  );
}
