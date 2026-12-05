import { useCallback, useEffect, useState } from "react";
import { JobPreviewModal } from "../components/JobPreviewModal";
import { JobRow } from "../components/JobRow";
import { useHubSocket } from "../realtime";
import { apiRequest, errorMessage, type Job, type JobStatus, type UserRole } from "../types";

function readStoredHostCode(): string {
  try {
    return (localStorage.getItem("etp:host_code") ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 6);
  } catch {
    return "";
  }
}

export function JobsPage({ mode, role }: { mode: "queue" | "history"; role: UserRole }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [previewJob, setPreviewJob] = useState<Job | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const hostCode = role === "sender" ? readStoredHostCode() : "";

  const refresh = useCallback(async () => {
    const path = role === "sender" ? "/api/jobs" : "/api/printer/queue";
    try {
      const result = await apiRequest<{ data: { jobs: Job[] } }>(path);
      setJobs(result.data.jobs);
      setError("");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [role]);

  const wsConnected = useHubSocket(
    role === "sender" && hostCode.length === 6 ? `/api/ws?role=sender&code=${encodeURIComponent(hostCode)}` : null,
    useCallback((event) => {
      if (event.type === "job:updated" && event.jobId && event.status) {
        setJobs((prev) => prev.map((job) => (job.id === event.jobId ? { ...job, status: event.status as JobStatus } : job)));
        void refresh();
      } else if (event.type === "job:purged" && event.jobId) {
        setJobs((prev) => prev.filter((job) => job.id !== event.jobId));
        setPreviewJob((prev) => (prev && prev.id === event.jobId ? null : prev));
        void refresh();
      }
    }, [refresh]),
  );

  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Math.floor(Date.now() / 1000);
      setJobs((prev) => {
        const next = prev.filter((job) => job.expiresAt > now);
        return next.length === prev.length ? prev : next;
      });
      setPreviewJob((prev) => (prev && prev.expiresAt <= now ? null : prev));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    void refresh();
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, wsConnected ? 15_000 : 3000);
    return () => { document.removeEventListener("visibilitychange", onVisible); window.clearInterval(timer); };
  }, [refresh, wsConnected]);

  const visibleJobs = jobs.filter((job) => mode === "queue"
    ? ["QUEUED", "CLAIMED", "PRINTING", "UNCERTAIN"].includes(job.status)
    : ["COMPLETED", "FAILED", "CANCELLED", "EXPIRED"].includes(job.status));

  async function cancel(id: string) {
    try {
      await apiRequest(`/api/jobs/${id}/cancel`, { method: "POST" });
      setJobs((prev) => prev.map((job) => (job.id === id ? { ...job, status: "CANCELLED" } : job)));
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  async function resolveUncertain(id: string, status: "COMPLETED" | "FAILED") {
    setError("");
    try {
      await apiRequest(`/api/printer/jobs/${id}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      await refresh();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  return (
    <section className="page-content">
      <header className="page-header"><div><p className="eyebrow">Epson Temp Print</p><h1>{mode === "queue" ? "Hàng đợi" : "Lịch sử lệnh in"}</h1></div></header>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <section className="panel jobs-panel">
        <div className="panel-heading"><h2>{mode === "queue" ? "Lệnh đang xử lý" : "Lệnh đã kết thúc"}</h2><button className="button button-small button-subtle" onClick={() => void refresh()}>Làm mới</button></div>
        {loading ? <p className="empty-state" role="status">Đang tải dữ liệu…</p> : visibleJobs.length === 0 ? (
          <p className="empty-state">{mode === "queue" ? "Không có lệnh nào đang chờ." : "Chưa có lệnh in trong lịch sử."}</p>
        ) : (
          <div className="job-list">{visibleJobs.map((job) => <JobRow
            key={job.id}
            job={job}
            actions={(
              <div className="job-action-group">
                <button type="button" className="button button-small button-outline" onClick={() => setPreviewJob(job)}>Xem bản in</button>
                {role === "sender" && job.status === "QUEUED" && (
                  <button type="button" className="button button-small button-danger" onClick={() => void cancel(job.id)}>Hủy lệnh</button>
                )}
                {role === "printer" && job.status === "UNCERTAIN" && (
                  <>
                    <button type="button" className="button button-small button-outline" onClick={() => void resolveUncertain(job.id, "COMPLETED")}>Xác nhận đã in</button>
                    <button type="button" className="button button-small button-danger" onClick={() => void resolveUncertain(job.id, "FAILED")}>Xác nhận chưa in</button>
                  </>
                )}
              </div>
            )}
          />)}</div>
        )}
      </section>
      {previewJob && <JobPreviewModal job={previewJob} role={role} onClose={() => setPreviewJob(null)} />}
    </section>
  );
}
