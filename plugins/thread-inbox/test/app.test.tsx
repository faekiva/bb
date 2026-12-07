// @vitest-environment jsdom
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { describe, expect, it } from "vitest";
import { type FocusReport, focusReportSchema } from "../src/focus.js";

const app = await loadPluginApp(() => import("../app.js"));
const overlay = app.appOverlays[0];

if (overlay === undefined) throw new Error("app registers no overlay");

function render(threadId: string | null) {
  const reports: FocusReport[] = [];
  const slot = renderSlot(overlay, {}, {
    context: { threadId },
    rpc: {
      focus_report: (input) => {
        const report = focusReportSchema.parse(input);
        reports.push(report);
        return {
          focusedThreadIds: report.threadId === null ? [] : [report.threadId],
        };
      },
    },
  });
  return { slot, reports };
}

describe("given a connected window showing a thread", () => {
  it("then the window reports the thread it is looking at", async () => {
    const { slot, reports } = render("thr-1");

    expect(reports.at(-1)).toMatchObject({ threadId: "thr-1" });
    expect(typeof reports.at(-1)?.windowId).toBe("string");
    expect(reports.at(-1)?.windowId).not.toBe("");

    slot.unmount();
  });

  it("then a window that loses its connection stops counting and reports again when it comes back", async () => {
    const { slot, reports } = render("thr-1");
    const windowId = reports.at(-1)?.windowId;

    await slot.behavior.setRealtimeConnectionState("reconnecting");

    expect(reports.at(-1)).toEqual({ windowId, threadId: null });

    await slot.behavior.setRealtimeConnectionState("connected");

    expect(reports.at(-1)).toEqual({ windowId, threadId: "thr-1" });

    slot.unmount();
  });

  it("then a window that closes forgets the thread it showed", async () => {
    const { slot, reports } = render("thr-1");
    const windowId = reports.at(-1)?.windowId;

    slot.unmount();

    expect(reports.at(-1)).toEqual({ windowId, threadId: null });
  });
});
