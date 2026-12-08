import type { ConnectedSenderInfo, Job, JobStatus } from "./types";

export interface OutcomeNotice {
  tone: "success" | "warning" | "error";
  title: string;
  text: string;
  tag: string;
}

export function supportsBrowserNotifications(): boolean {
  return typeof Notification !== "undefined";
}

export async function ensureNotificationPermission(): Promise<NotificationPermission | "unsupported"> {
  if (!supportsBrowserNotifications()) return "unsupported";
  if (Notification.permission === "granted" || Notification.permission === "denied") {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function jobOutcomeNotice(
  job: Pick<Job, "id" | "fileName" | "status">,
  previousStatus: JobStatus | undefined,
  printerHost: string | null,
): OutcomeNotice | null {
  if (previousStatus === job.status) return null;
  const hostSuffix = printerHost ? ` tại ${printerHost}` : "";
  if (job.status === "COMPLETED") {
    return {
      tone: "success",
      title: "Đã in hoàn tất",
      text: `Tài liệu "${job.fileName}" đã in xong${hostSuffix}.`,
      tag: `etp-job-${job.id}-completed`,
    };
  }
  if (job.status === "FAILED") {
    return {
      tone: "error",
      title: "In thất bại",
      text: `Không thể in "${job.fileName}"${hostSuffix}. Hãy kiểm tra lại với máy chủ.`,
      tag: `etp-job-${job.id}-failed`,
    };
  }
  if (job.status === "UNCERTAIN") {
    return {
      tone: "warning",
      title: "Cần kiểm tra bản in",
      text: `Chưa rõ kết quả in tài liệu "${job.fileName}"${hostSuffix} — hãy kiểm tra lại.`,
      tag: `etp-job-${job.id}-uncertain`,
    };
  }
  return null;
}

export function formatSenderDeviceMeta(sender: Pick<ConnectedSenderInfo, "os" | "browser" | "deviceType">): string {
  return [sender.os, sender.browser].filter(Boolean).join(" · ")
    || (sender.deviceType === "mobile" ? "Điện thoại" : sender.deviceType === "tablet" ? "Máy tính bảng" : "Máy tính");
}

export function senderConnectNotice(joined: ConnectedSenderInfo[]): OutcomeNotice | null {
  if (joined.length === 0) return null;
  if (joined.length === 1) {
    const sender = joined[0];
    const meta = formatSenderDeviceMeta(sender);
    return {
      tone: "success",
      title: "Máy con mới kết nối",
      text: `Máy con "${sender.label}" (${meta}) vừa kết nối vào máy chủ.`,
      tag: `etp-sender-${sender.id}`,
    };
  }
  return {
    tone: "success",
    title: "Có máy con mới kết nối",
    text: `${joined.length} máy con mới vừa kết nối: ${joined.map((item) => item.label).join(", ")}.`,
    tag: "etp-senders-join",
  };
}

export function jobQueuedNotice(
  jobs: Array<Pick<Job, "id" | "fileName" | "copies" | "paperSize" | "printSettings">>,
): OutcomeNotice | null {
  if (jobs.length === 0) return null;
  if (jobs.length === 1) {
    const job = jobs[0];
    const printer = job.printSettings?.printerName ? ` · ${job.printSettings.printerName}` : "";
    return {
      tone: "success",
      title: "Có tài liệu mới cần in",
      text: `"${job.fileName}" (${job.copies} bản · ${job.paperSize}${printer}).`,
      tag: `etp-job-${job.id}-queued`,
    };
  }
  const preview = jobs.slice(0, 3).map((item) => item.fileName).join(", ");
  const suffix = jobs.length > 3 ? ` và ${jobs.length - 3} tệp khác` : "";
  return {
    tone: "success",
    title: "Có tài liệu mới cần in",
    text: `${jobs.length} tài liệu mới: ${preview}${suffix}.`,
    tag: "etp-jobs-queued",
  };
}

export function sendDesktopNotification(notice: Pick<OutcomeNotice, "title" | "text" | "tag">, force = false): boolean {
  if (!supportsBrowserNotifications() || Notification.permission !== "granted") return false;
  if (!force && typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus()) {
    return false;
  }
  try {
    const popup = new Notification(notice.title, {
      body: notice.text,
      icon: "/favicon.png",
      tag: notice.tag,
    });
    popup.onclick = () => {
      try { window.focus(); } catch { /* Optional window focus. */ }
      popup.close();
    };
    return true;
  } catch {
    return false;
  }
}
