import { filedMessage } from "../filing/text.js";
import type { FilingDestination, FiledFind } from "../filing/types.js";

export const FILE_IT_LABEL = "File it";

export interface FilingButton {
  readonly label: string;
  readonly destination: string | null;
  readonly reason: string | null;
  readonly enabled: boolean;
}

export function filingButton(
  destination: FilingDestination | undefined,
): FilingButton {
  if (destination === undefined) {
    return {
      label: FILE_IT_LABEL,
      destination: null,
      reason: "Working out where it goes…",
      enabled: false,
    };
  }
  if (destination.kind === "unavailable") {
    return {
      label: FILE_IT_LABEL,
      destination: null,
      reason: destination.reason,
      enabled: false,
    };
  }
  return {
    label: FILE_IT_LABEL,
    destination: destination.label,
    reason: destination.kind === "forge" ? destination.because : null,
    enabled: true,
  };
}

export function filedNotice(filed: FiledFind): string {
  return filedMessage(filed);
}

export function filingFailure(error: unknown): string {
  return error instanceof Error && error.message.trim() !== ""
    ? error.message.trim()
    : "Nothing was filed.";
}
