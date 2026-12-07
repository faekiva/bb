import { Icon } from "@/components/ui/icon";
import type { ThreadActions } from "./use-press.js";
import type { ThreadPressAction } from "./types.js";

const PRESS_ICONS: Record<ThreadPressAction, string> = {
  nudge: "Sent",
  shelve: "Archive",
  unshelve: "ArchiveRestore",
  archive: "Archive",
  unarchive: "ArchiveRestore",
  "keep-shelved": "Clock",
};

export interface PressButtonProps {
  threadId: string;
  action: ThreadPressAction;
  label: string;
  hint: string;
  actions: ThreadActions;
}

export function PressButton({
  threadId,
  action,
  label,
  hint,
  actions,
}: PressButtonProps) {
  const pending = actions.pending(threadId, action);
  return (
    <button
      type="button"
      data-press-action={action}
      data-press-thread={threadId}
      title={hint}
      aria-label={`${label}: ${hint}`}
      disabled={pending}
      onClick={() => {
        void actions.press(threadId, action);
      }}
      className="inline-flex items-center gap-1 rounded-md border border-border-hairline px-2 py-0.5 text-2xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
    >
      <Icon
        name={PRESS_ICONS[action]}
        aria-hidden="true"
        className="size-3"
      />
      {label}
    </button>
  );
}
