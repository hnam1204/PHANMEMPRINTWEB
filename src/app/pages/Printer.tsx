import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest, errorMessage, formatTime, type Job } from "../types";
import { copyText, printerSessionId } from "../device";
import { JobRow } from "../components/JobRow";
import { StatusBadge } from "../components/StatusBadge";

interface PrinterOverview {
  code: string;
  hostName: string;
  leaseExpiresAt: number;
  queued: number;
  attention: number;
  completedToday: number;
  jobs: Job[];
}

const terminal = new Set(["COMPLETED", "FAILED", "CANCELLED", "EXPIRED"]);

export function Printer({
  hostName,
  onChangeDevice,
  onRefreshDevice,
}: {
  hostName: string;
  onChangeDevice: () => void;
  onRefreshDevice: () => Promise<void>;
}) {
  const [ready, setReady] = useState(false);
  const [hostCode, setHostCode] = useState("");
  const [overview, setOverview] = useState<PrinterOverview | null>(null);
  const [currentJob, setCurrentJob] = useState<Job | null>(null);
  const [documentLoaded, setDocumentLoaded] = useState(false);
  const [pending, setPending] = useState(false);
  const [busyConflict, setBusyConflict] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const frameRef = useRef<HTMLIFrameElement>(null);
  const pollLock = useRef(false);
  const registration = useRef<Promise<{ data: { code: string } }> | null>(null);
  const currentJobRef = useRef(currentJob);
  currentJobRef.current = currentJob;

  const refreshQueue = useCallback(async () => {
    if (pollLock.current) return;
    pollLock.current = true;
    try {
      const response = await apiRequest<{ data: PrinterOverview }>("/api/printer/queue");
      setOverview(response.data);
      if (response.data.code) setHostCode(response.data.code);
      setReady(true);
      setError("");
      const active = response.data.jobs.find((job) => job.status === "PRINTING" || job.status === "CLAIMED");
      if (active) {
        setCurrentJob(active);
      } else if (!currentJobRef.current) {
        const claimed = await apiRequest<{ data: { job: Job | null } }>("/api/printer/claim", { method: "POST" });
        if (claimed.data.job) {
          setCurrentJob(claimed.data.job);
          setDocumentLoaded(false);
        }
      } else setCurrentJob(null);
    } catch (cause) {
      setReady(false);
      setError(errorMessage(cause));
      await onRefreshDevice().catch(() => undefined);
    } finally {
      pollLock.current = false;
    }
  }, [onRefreshDevice]);

  useEffect(() => {
    let active = true;
    if (!registration.current) {
      registration.current = apiRequest<{ data: { code: string } }>("/api/printer/register", {
        method: "POST",
        body: JSON.stringify({ session_id: printerSessionId }),
      });
    }
    void registration.current
      .then((res) => {
        if (active) {
          setHostCode(res.data.code);
          setBusyConflict(false);
          setReady(true);
        }
      })
      .catch((cause: { code?: string }) => {
        if (active) {
          setBusyConflict(cause?.code === "PRINTER_BUSY");
          setError(errorMessage(cause));
        }
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!ready) return;
    void refreshQueue();
    const poller = window.setInterval(() => void refreshQueue(), 3000);
    const heartbeat = window.setInterval(() => {
      void apiRequest("/api/printer/heartbeat", { method: "POST" }).catch((cause) => {
        setReady(false);
        setError(errorMessage(cause));
        void onRefreshDevice().catch(() => undefined);
      });
    }, 20_000);
    return () => { window.clearInterval(poller); window.clearInterval(heartbeat); };
  }, [ready, refreshQueue, onRefreshDevice]);

  async function activate(force = false) {
    setPending(true);
    setError("");
    try {
      const res = await apiRequest<{ data: { code: string } }>("/api/printer/register", {
        method: "POST",
        body: JSON.stringify({ session_id: printerSessionId, ...(force ? { force: true } : {}) }),
      });
      setHostCode(res.data.code);
      setBusyConflict(false);
      setReady(true);
    } catch (cause) {
      setBusyConflict((cause as { code?: string })?.code === "PRINTER_BUSY");
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  async function rotateCode() {
    setPending(true);
    setError("");
    setMessage("");
    try {
      const res = await apiRequest<{ data: { code: string } }>("/api/printer/rotate-code", { method: "POST" });
      setHostCode(res.data.code);
      setMessage("Đã tạo mã máy chủ mới.");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  async function copyValue(value: string, successText: string) {
    setError("");
    try {
      await copyText(value);
      setMessage(successText);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  async function updateStatus(status: "COMPLETED" | "FAILED" | "UNCERTAIN") {
    if (!currentJob) return;
    setPending(true);
    setError("");
    try {
      await apiRequest(`/api/printer/jobs/${currentJob.id}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      setCurrentJob(null);
      setDocumentLoaded(false);
      setMessage(status === "COMPLETED" ? "Đã ghi nhận xác nhận hoàn thành." : status === "FAILED" ? "Lệnh đã được đánh dấu thất bại." : "Lệnh được giữ ở trạng thái chưa xác nhận.");
      await refreshQueue();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  async function resolveUncertain(jobId: string, status: "COMPLETED" | "FAILED") {
    setPending(true);
    setError("");
    try {
      await apiRequest(`/api/printer/jobs/${jobId}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      setMessage(status === "COMPLETED" ? "Đã xác nhận lệnh mơ hồ được in xong." : "Đã xác nhận lệnh mơ hồ chưa in được.");
      await refreshQueue();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  async function printCurrentDocument() {
    if (pending || !currentJob || currentJob.status !== "CLAIMED" || !documentLoaded || !frameRef.current?.contentWindow) return;
    setPending(true);
    setError("");
    try {
      await apiRequest(`/api/printer/jobs/${currentJob.id}/status`, { method: "POST", body: JSON.stringify({ status: "PRINTING" }) });
      setCurrentJob({ ...currentJob, status: "PRINTING" });
      frameRef.current.contentWindow.focus();
      frameRef.current.contentWindow.print();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  const activeJobs = overview?.jobs.filter((job) => !terminal.has(job.status)) ?? [];
  const formattedCode = hostCode ? `${hostCode.slice(0, 3)} ${hostCode.slice(3)}` : "------";
  const senderLink = hostCode ? `${window.location.origin}/gui?host=${hostCode}` : "";

  return (
    <main className="printer-page">
      <header className="printer-header">
        <div>
          <p className="eyebrow">Epson Temp Print</p>
          <h1>Máy chủ – chế độ nhận lệnh in</h1>
          <p className="printer-host">{hostName}</p>
        </div>
        <div className="printer-header-actions">
          <span className={`printer-pill${ready ? " is-ready" : ""}`}><span className="connection-dot" aria-hidden="true" />{ready ? "Đang hoạt động" : "Chưa hoạt động"}</span>
          <button className="button button-small button-subtle" onClick={onChangeDevice}>Đổi vai trò</button>
        </div>
      </header>

      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {message && <p className="notice notice-success" role="status">{message}</p>}

      {ready && hostCode && (
        <section className="panel host-code-banner" aria-label="Mã kết nối máy chủ">
          <div className="host-code-main">
            <span className="eyebrow">Mã máy chủ cho máy con nhập</span>
            <strong className="host-code-value" aria-label={`Mã máy chủ ${hostCode}`}>{formattedCode}</strong>
            <p>Khách mở web chọn <strong>Máy con</strong> rồi nhập mã này để gửi tài liệu vào máy in.</p>
          </div>
          <div className="host-code-actions">
            <button className="button button-primary" disabled={pending} onClick={() => void copyValue(hostCode, "Đã sao chép mã máy chủ.")}>Sao chép mã</button>
            <button className="button button-outline" disabled={pending} onClick={() => void copyValue(senderLink, "Đã sao chép liên kết cho máy con.")}>Sao chép link máy con</button>
            <button className="button button-subtle" disabled={pending} onClick={() => void rotateCode()}>Đổi mã mới</button>
          </div>
        </section>
      )}

      {!ready && (
        <section className="panel printer-activate">
          <h2>Kết nối máy chủ</h2>
          <p>{busyConflict
            ? "Có thể tab trước vừa đóng hoặc trình duyệt vừa tải lại. Nếu chỉ có tab này đang mở, bấm nút bên dưới để nhận lại quyền ngay."
            : "Giữ cửa sổ này mở để nhận lệnh in từ máy con. Chỉ một tab trên máy tính này được giữ khóa."}</p>
          {busyConflict && (
            <button className="button button-primary" disabled={pending} onClick={() => void activate(true)}>
              {pending ? "Đang kết nối…" : "Nhận lại quyền máy chủ ngay"}
            </button>
          )}
          <button className={`button ${busyConflict ? "button-outline" : "button-primary"}`} disabled={pending} onClick={() => void activate(false)}>
            {pending ? "Đang kết nối…" : "Thử lại kết nối"}
          </button>
          <button className="button button-subtle" onClick={onChangeDevice}>Đổi vai trò</button>
        </section>
      )}

      {ready && (
        <div className="printer-grid">
          <section className="panel current-print-panel" aria-labelledby="current-print-heading">
            <div className="panel-heading"><div><p className="eyebrow">ĐANG IN</p><h2 id="current-print-heading">{currentJob?.fileName ?? "Không có lệnh đang in"}</h2></div>{currentJob && <StatusBadge status={currentJob.status} />}</div>
            {currentJob ? (
              <>
                <p className="current-print-meta">{currentJob.copies} bản · {currentJob.paperSize} · {currentJob.orientation === "PORTRAIT" ? "Dọc" : "Ngang"} · {currentJob.colorMode === "MONO" ? "Đen trắng" : "Màu"} · gửi từ {currentJob.hostName}</p>
                <div className="document-frame-wrap">
                  <iframe
                    ref={frameRef}
                    key={currentJob.id}
                    className="document-frame"
                    src={`/api/printer/jobs/${currentJob.id}/file?session_id=${printerSessionId}`}
                    title={`Xem trước ${currentJob.fileName}`}
                    onLoad={() => setDocumentLoaded(true)}
                  />
                  {!documentLoaded && <p className="frame-loading" role="status">Đang tải tài liệu…</p>}
                </div>
                <div className="print-actions">
                  <button className="button button-primary" disabled={!documentLoaded || pending || currentJob.status !== "CLAIMED"} onClick={() => void printCurrentDocument()}>Mở hộp thoại in Epson</button>
                  <button className="button button-subtle" disabled={pending || currentJob.status !== "PRINTING"} onClick={() => void updateStatus("UNCERTAIN")}>Không chắc kết quả</button>
                  <button className="button button-danger" disabled={pending} onClick={() => void updateStatus("FAILED")}>Đánh dấu không in được</button>
                  <button className="button button-outline" disabled={pending || currentJob.status !== "PRINTING"} onClick={() => void updateStatus("COMPLETED")}>Xác nhận đã in xong</button>
                </div>
                <p className="form-footnote">Chỉ xác nhận hoàn thành sau khi đã kiểm tra giấy in thực tế.</p>
              </>
            ) : <p className="empty-state">Đang chờ máy con nhập mã {formattedCode} và gửi tài liệu.</p>}
          </section>

          <div className="printer-side-column">
            <section className="panel printer-stats" aria-label="Thống kê máy chủ">
              <div className="stat-item"><span>Đang chờ</span><strong>{overview?.queued ?? 0}</strong></div>
              <div className="stat-item"><span>Hoàn thành hôm nay</span><strong>{overview?.completedToday ?? 0}</strong></div>
              <div className="stat-item"><span>Cần kiểm tra</span><strong className={overview?.attention ? "stat-warning" : ""}>{overview?.attention ?? 0}</strong></div>
              <div className="stat-item"><span>Kiểm tra lệnh mới</span><strong className="stat-small">Tự động mỗi 3 giây</strong></div>
            </section>
            <section className="panel printer-log">
              <div className="panel-heading"><h2>Nhật ký gần đây</h2></div>
              {activeJobs.length === 0 ? <p className="empty-state">Chưa có lệnh in.</p> : (
                <div className="job-list">{activeJobs.slice(0, 6).map((job) => <JobRow
                  key={job.id}
                  job={job}
                  actions={job.status === "UNCERTAIN" ? (
                    <div className="job-action-group">
                      <button className="button button-small button-outline" disabled={pending} onClick={() => void resolveUncertain(job.id, "COMPLETED")}>Xác nhận đã in</button>
                      <button className="button button-small button-danger" disabled={pending} onClick={() => void resolveUncertain(job.id, "FAILED")}>Xác nhận chưa in</button>
                    </div>
                  ) : undefined}
                />)}</div>
              )}
            </section>
            <aside className="printer-reminder">
              <h2>Để máy chủ luôn nhận lệnh</h2>
              <ul><li>Giữ cửa sổ này mở</li><li>Đảm bảo máy tính không ngủ</li><li>Máy in bật và có giấy</li><li>Kiểm tra bản in trước khi xác nhận</li></ul>
            </aside>
            <p className="printer-time">Cập nhật gần nhất: {overview ? formatTime(Math.floor(Date.now() / 1000)) : "Đang kết nối…"}</p>
          </div>
        </div>
      )}
    </main>
  );
}
