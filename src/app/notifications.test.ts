import { afterEach, describe, expect, it, vi } from "vitest";
import { jobOutcomeNotice, sendDesktopNotification } from "./notifications";

afterEach(() => vi.unstubAllGlobals());

describe("sender outcome notifications", () => {
  it("builds distinct notices when a job completes, fails, or becomes uncertain", () => {
    expect(jobOutcomeNotice({ id: "1", fileName: "hd.pdf", status: "COMPLETED" }, "PRINTING", "MSI")).toEqual({
      tone: "success",
      title: "Đã in hoàn tất",
      text: 'Tài liệu "hd.pdf" đã in xong tại MSI.',
      tag: "etp-job-1-completed",
    });

    expect(jobOutcomeNotice({ id: "2", fileName: "doc.pdf", status: "FAILED" }, "CLAIMED", null)?.tone).toBe("error");
    expect(jobOutcomeNotice({ id: "3", fileName: "bill.pdf", status: "UNCERTAIN" }, "PRINTING", "MSI")?.tone).toBe("warning");
    expect(jobOutcomeNotice({ id: "4", fileName: "a.pdf", status: "COMPLETED" }, "COMPLETED", "MSI")).toBeNull();
    expect(jobOutcomeNotice({ id: "5", fileName: "b.pdf", status: "PRINTING" }, "CLAIMED", "MSI")).toBeNull();
  });

  it("shows desktop notification only when permitted and tab is backgrounded or force-enabled", () => {
    const instances: Array<{ title: string; options: NotificationOptions }> = [];
    class MockNotification {
      static permission: NotificationPermission = "granted";
      onclick: (() => void) | null = null;
      close = vi.fn();
      constructor(title: string, options: NotificationOptions) {
        instances.push({ title, options });
      }
    }
    vi.stubGlobal("Notification", MockNotification);
    vi.stubGlobal("document", { visibilityState: "visible", hasFocus: () => true });

    expect(sendDesktopNotification({ title: "Done", text: "ok", tag: "t1" })).toBe(false);
    expect(instances).toHaveLength(0);

    vi.stubGlobal("document", { visibilityState: "hidden", hasFocus: () => false });
    expect(sendDesktopNotification({ title: "Done", text: "ok", tag: "t2" })).toBe(true);
    expect(instances).toHaveLength(1);
    expect(instances[0].title).toBe("Done");
    expect(instances[0].options.tag).toBe("t2");
  });
});
