import type { Job, JobStatus } from "./types";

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
      text: `Lệnh "${job.fileName}" chưa xác nhận kết quả${hostSuffix}.`,
      tag: `etp-job-${job.id}-uncertain`,
    };
  }
  return null;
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
