import { experimental_useThreadRequests as useThreadRequests } from "@get-bb/plugin-sdk/app";
import { createContext, useContext, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ArchivePlan } from "../archive-plan.js";
import { isRunning, plural } from "../graph.js";

const LISTED_TITLES = 8;

interface ArchiveRequest {
  title: string;
  plan: ArchivePlan;
}

const ArchiveConfirmContext = createContext<(request: ArchiveRequest) => void>(
  () => {},
);

export function useArchiveConfirm(): (request: ArchiveRequest) => void {
  return useContext(ArchiveConfirmContext);
}

export function ArchiveConfirmProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<ArchiveRequest | null>(null);
  const requests = useThreadRequests();
  return (
    <ArchiveConfirmContext.Provider value={setRequest}>
      {children}
      <Dialog
        open={request !== null}
        onOpenChange={(open) => {
          if (!open) setRequest(null);
        }}
      >
        <DialogContent>
          {request === null ? null : (
            <ArchiveConfirmForm
              request={request}
              onCancel={() => setRequest(null)}
              onConfirm={(threadIds) => {
                setRequest(null);
                void requests.requestArchive(threadIds);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </ArchiveConfirmContext.Provider>
  );
}

function ArchiveConfirmForm({
  request: { title, plan },
  onCancel,
  onConfirm,
}: {
  request: ArchiveRequest;
  onCancel: () => void;
  onConfirm: (threadIds: string[]) => void;
}) {
  const threads = [...plan.chosen, ...plan.children];
  const running = threads.filter(isRunning).length;
  const unlisted = threads.length - LISTED_TITLES;
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onConfirm(threads.map(({ id }) => id));
      }}
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {plan.children.length > 0
            ? `This also archives ${plural(plan.children.length, "child thread")}. `
            : null}
          {running > 0
            ? `This stops the current work in ${plural(running, "thread")}. `
            : null}
          You can restore archived threads later.
        </DialogDescription>
      </DialogHeader>
      <ul className="grid gap-1 text-xs text-muted-foreground">
        {threads.slice(0, LISTED_TITLES).map((thread) => (
          <li key={thread.id} className="truncate">
            {thread.title}
          </li>
        ))}
        {unlisted > 0 ? <li>and {unlisted} more</li> : null}
      </ul>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit">Archive</Button>
      </DialogFooter>
    </form>
  );
}
