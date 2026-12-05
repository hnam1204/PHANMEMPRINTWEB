import { isBrowserPrintable } from "../../shared/magic";
import { printerSessionId, supportsInlinePdfIframe } from "../device";
import { formatBytes, formatPrintSummary, formatTime, type Job, type UserRole } from "../types";
import { Modal } from "./Modal";
import { StatusBadge } from "./StatusBadge";

const DELETED_STATUSES = new Set(["COMPLETED", "CANCELLED", "EXPIRED"]);

export function JobPreviewModal({
  job,
  role,
  onClose,
}: {
  job: Job;
  role: UserRole;
  onClose: () => void;
}) {
  const now = Math.floor(Date.now() / 1000);
  const expired = job.expiresAt <= now || DELETED_STATUSES.has(job.status);
  const printerCanStream = role === "printer" && ["CLAIMED", "PRINTING", "UNCERTAIN"].includes(job.status);
  const canStreamFile = !expired && (role === "sender" || printerCanStream);
  const fileUrl = role === "sender"
    ? `/api/jobs/${job.id}/file`
    : `/api/printer/jobs/${job.id}/file?session_id=${printerSessionId}`;
  const downloadUrl = role === "sender" ? `${fileUrl}?download=1` : `${fileUrl}&download=1`;
  const printable = isBrowserPrintable(job.contentType);
  const ext = (job.fileName.split(".").pop() ?? "FILE").toUpperCase().slice(0, 8);

  return (
    <Modal title="Chi tiết bản in" onClose={onClose}>
      <div className="job-preview-meta">
        <div className="job-preview-head">
          <strong>{job.fileName}</strong>
          <StatusBadge status={job.status} />
        </div>
        <p className="job-preview-sub">
          {job.hostName} · Gửi lúc {formatTime(job.createdAt)} · {formatBytes(job.sizeBytes)}
        </p>
        <p className="job-preview-config">{formatPrintSummary(job)}</p>
      </div>

      {canStreamFile ? (
        printable ? (
          job.contentType === "application/pdf" && !supportsInlinePdfIframe() ? (
            <div className="file-sheet-preview">
              <span className="file-ext-pill">PDF</span>
              <strong>{job.fileName}</strong>
              <p>{formatBytes(job.sizeBytes)} · Trình duyệt di động này mở PDF bằng trình xem riêng của máy.</p>
              <div className="kiosk-actions">
                <a className="button button-primary" href={fileUrl} target="_blank" rel="noopener noreferrer">Mở xem PDF</a>
                <a className="button button-outline" href={downloadUrl} download={job.fileName}>Tải tệp xuống</a>
              </div>
            </div>
          ) : (
            <>
              <div className={`modal-preview-wrap${job.colorMode === "MONO" ? " is-mono" : ""}`}>
                {job.contentType.startsWith("image/") ? (
                  <img className="modal-preview-img" src={fileUrl} alt={`Xem bản in ${job.fileName}`} />
                ) : (
                  <iframe className="modal-preview-frame" src={fileUrl} title={`Xem bản in ${job.fileName}`} />
                )}
              </div>
              <div className="modal-preview-actions">
                <a className="button button-small button-outline" href={downloadUrl} download={job.fileName}>Tải tệp xuống</a>
              </div>
            </>
          )
        ) : (
          <div className="file-sheet-preview">
            <span className="file-ext-pill">{ext}</span>
            <strong>{job.fileName}</strong>
            <p>{formatBytes(job.sizeBytes)} · Định dạng này được tải về để mở in trên máy.</p>
            <a className="button button-primary" href={downloadUrl} download={job.fileName}>Tải tệp xuống</a>
          </div>
        )
      ) : (
        <p className="notice notice-warning">
          {expired
            ? "Tệp đã hết hạn sau 5 phút hoặc đã được xóa sau khi hoàn tất/hủy. Chỉ còn lưu thông tin và cấu hình lệnh in."
            : "Lệnh đang chờ trong hàng đợi — tệp sẽ hiển thị ngay khi máy chủ nhận lệnh."}
        </p>
      )}
    </Modal>
  );
}
