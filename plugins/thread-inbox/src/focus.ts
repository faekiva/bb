import { z } from "zod";

export const focusReportSchema = z.object({
  windowId: z.string().min(1),
  threadId: z.string().min(1).nullable(),
});

export type FocusReport = z.infer<typeof focusReportSchema>;

export interface FocusSignal {
  isFocused(threadId: string): boolean;
}

export interface FocusRegistry extends FocusSignal {
  report(report: FocusReport): void;
  focusedThreadIds(): string[];
}

export function createFocusRegistry(): FocusRegistry {
  const windows = new Map<string, string>();

  return {
    report({ windowId, threadId }) {
      if (threadId === null) windows.delete(windowId);
      else windows.set(windowId, threadId);
    },

    isFocused(threadId) {
      for (const shown of windows.values()) {
        if (shown === threadId) return true;
      }
      return false;
    },

    focusedThreadIds() {
      return [...new Set(windows.values())];
    },
  };
}
