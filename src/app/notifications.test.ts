import { afterEach, describe, expect, it, vi } from "vitest";
import { jobOutcomeNotice, jobQueuedNotice, sendDesktopNotification, senderConnectNotice } from "./notifications";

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

  it("builds notifications when single or multiple client devices connect to the host", () => {
    expect(senderConnectNotice([])).toBeNull();
    expect(senderConnectNotice([
      { id: "d1", label: "Quay-Thu-Ngan", os: "Windows", browser: "Chrome", deviceType: "desktop", connectedAt: 1000 },
    ])).toEqual({
      tone: "success",
      title: "Máy con mới kết nối",
      text: 'Máy con "Quay-Thu-Ngan" (Windows · Chrome) vừa kết nối vào máy chủ.',
      tag: "etp-sender-d1",
    });
    expect(senderConnectNotice([
      { id: "d1", label: "Quay-1", os: "Windows", browser: "Chrome", deviceType: "desktop", connectedAt: 1000 },
      { id: "d2", label: "Ke-Toan", os: "iOS", browser: "Safari", deviceType: "mobile", connectedAt: 1001 },
    ])?.text).toContain("2 máy con mới vừa kết nối: Quay-1, Ke-Toan");
  });

  it("builds notices when client devices enqueue single or multiple new print jobs", () => {
    expect(jobQueuedNotice([])).toBeNull();
    expect(jobQueuedNotice([
      {
        id: "j1",
        fileName: "hop-dong.pdf",
        copies: 2,
        paperSize: "A4",
        printSettings: {
          printerName: "EPSON L3210",
          paperSize: "A4",
          pageRange: "all",
          pageRangeText: "",
          pagesPerSheet: 1,
          margin: "default",
          marginMm: 10,
          scaleMode: "default",
          scalePercent: 100,
          duplex: "one-sided",
        },
      },
    ])).toEqual({
      tone: "success",
      title: "Có tài liệu mới cần in",
      text: '"hop-dong.pdf" (2 bản · A4 · EPSON L3210).',
      tag: "etp-job-j1-queued",
    });
    expect(jobQueuedNotice([
      { id: "a", fileName: "1.pdf", copies: 1, paperSize: "A4" },
      { id: "b", fileName: "2.docx", copies: 1, paperSize: "A4" },
    ])?.text).toContain("2 tài liệu mới: 1.pdf, 2.docx");
  });
});
