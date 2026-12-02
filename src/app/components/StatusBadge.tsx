import type { JobStatus } from "../types";

const labels: Record<JobStatus, string> = {
  QUEUED: "Đang chờ",
  CLAIMED: "Đã nhận lệnh",
  PRINTING: "Đang in",
  UNCERTAIN: "Chưa xác nhận",
  COMPLETED: "Hoàn thành",
  FAILED: "Thất bại",
  CANCELLED: "Đã hủy",
  EXPIRED: "Hết hạn",
};

export function StatusBadge({ status }: { status: JobStatus }) {
  return <span className={`status-badge status-${status.toLowerCase()}`}>{labels[status]}</span>;
}
