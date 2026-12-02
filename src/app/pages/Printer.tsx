import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest, errorMessage, formatTime, type Job } from "../types";
import { printerSessionId } from "../device";
import { JobRow } from "../components/JobRow";
import { StatusBadge } from "../components/StatusBadge";

interface PrinterOverview {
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
  const [overview, setOverview] = useState<PrinterOverview | null>(null);
  const [currentJob, setCurrentJob] = useState<Job | null>(null);
  const [documentLoaded, setDocumentLoaded] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const frameRef = useRef<HTMLIFrameElement>(null);
  const pollLock = useRef(false);
  const registration = useRef<Promise<unknown> | null>(null);
  const currentJobRef = useRef(currentJob); currentJobRef.current = currentJob;

  const refreshQueue = useCallback(async () => {
    if (pollLock.current) return;
    pollLock.current = true;
    try {
      const response = await apiRequest<{ data: PrinterOverview }>("/api/printer/queue");
      setOverview(response.data);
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
    if (!registration.current) registration.current = apiRequest("/api/printer/register", { method: "POST", body: JSON.stringify({ session_id: printerSessionId }) });
    void registration.current.then(() => { if (active) setReady(true); }).catch(cause => { if (active) setError(errorMessage(cause)); });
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
  }, [ready, refreshQueue]);

  async function activate() {
    setPending(true); setError("");
    try { await apiRequest("/api/printer/register", { method: "POST", body: JSON.stringify({ session_id: printerSessionId }) }); setReady(true); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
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
    setPending(true); setError("");
    try {
      await apiRequest(`/api/printer/jobs/${currentJob.id}/status`, { method: "POST", body: JSON.stringify({ status: "PRINTING" }) });
      setCurrentJob({ ...currentJob, status: "PRINTING" });
      frameRef.current.contentWindow.focus();
      frameRef.current.contentWindow.print();
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }

  const activeJobs = overview?.jobs.filter((job) => !terminal.has(job.status)) ?? [];

  return (
    <main className="printer-page">
      <header className="printer-header">
        <div><p className="eyebrow">Epson Temp Print</p><h1>Máy in – chế độ nhận lệnh</h1><p className="printer-host">{hostName}</p></div>
        <span className={`printer-pill${ready ? " is-ready" : ""}`}><span className="connection-dot" aria-hidden="true" />{ready ? "Đang hoạt động" : "Chưa hoạt động"}</span>
      </header>

      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {message && <p className="notice notice-success" role="status">{message}</p>}

      {!ready && (
        <section className="panel printer-activate">
          <h2>Kết nối máy in</h2><p>Thiết bị đã ghép nối. Giữ cửa sổ này mở để nhận lệnh. Chỉ một cửa sổ được giữ khóa.</p>
          <button className="button button-primary" disabled={pending} onClick={() => void activate()}>{pending ? "Đang kết nối…" : "Thử lại kết nối"}</button>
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
            ) : <p className="empty-state">Đang chờ máy con gửi tài liệu.</p>}
          </section>

          <div className="printer-side-column">
            <section className="panel printer-stats" aria-label="Thống kê máy in">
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
              <h2>Để máy in luôn nhận lệnh</h2>
              <ul><li>Giữ cửa sổ này mở</li><li>Đảm bảo máy tính không ngủ</li><li>Máy in bật và có giấy</li><li>Kiểm tra bản in trước khi xác nhận</li></ul>
            </aside>
            <p className="printer-time">Cập nhật gần nhất: {overview ? formatTime(Math.floor(Date.now() / 1000)) : "Đang kết nối…"}</p>
          </div>
        </div>
      )}
    </main>
  );
}
