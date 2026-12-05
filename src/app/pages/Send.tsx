import { useCallback, useEffect, useRef, useState } from "react";
import { FileDrop } from "../components/FileDrop";
import { JobRow } from "../components/JobRow";
import { useHubSocket } from "../realtime";
import { apiRequest, errorMessage, type Job, type JobStatus } from "../types";
import { randomId } from "../device";

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunkSize = 49_152;
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    parts.push(btoa(String.fromCharCode(...chunk)));
  }
  return parts.join("");
}

function normalizeHostInput(value: string): string {
  return value.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 6);
}

function savedHostCode(initialHostCode: string): string {
  if (initialHostCode) {
    try { localStorage.setItem("etp:host_code", initialHostCode); } catch { /* Optional storage. */ }
    return initialHostCode;
  }
  try {
    return normalizeHostInput(localStorage.getItem("etp:host_code") ?? "");
  } catch {
    return "";
  }
}

export function Send({ hostName, initialHostCode = "" }: { hostName: string; initialHostCode?: string }) {
  const [hostCode, setHostCode] = useState(() => savedHostCode(initialHostCode));
  const [connectedHost, setConnectedHost] = useState<string | null>(null);
  const [printerReady, setPrinterReady] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [copies, setCopies] = useState("1");
  const [paperSize, setPaperSize] = useState("A4");
  const [orientation, setOrientation] = useState("PORTRAIT");
  const [colorMode, setColorMode] = useState("MONO");
  const [jobs, setJobs] = useState<Job[]>([]);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const attempt = useRef<{ file: File; options: string; key: string } | null>(null);

  const normalizedCode = normalizeHostInput(hostCode);

  const refresh = useCallback(async () => {
    try {
      const jobsReq = apiRequest<{ data: { jobs: Job[] } }>("/api/jobs");
      const statusReq = normalizedCode.length === 6
        ? apiRequest<{ data: { active: boolean; printer_host: string | null } }>(`/api/status?code=${encodeURIComponent(normalizedCode)}`)
        : Promise.resolve(null);
      const [jobResponse, statusResponse] = await Promise.all([jobsReq, statusReq]);
      setJobs(jobResponse.data.jobs);
      if (statusResponse) {
        setPrinterReady(Boolean(statusResponse.data.active));
        setConnectedHost(statusResponse.data.printer_host);
      } else {
        setPrinterReady(false);
        setConnectedHost(null);
      }
      setError("");
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, [normalizedCode]);

  const wsConnected = useHubSocket(
    normalizedCode.length === 6 && printerReady ? `/api/ws?role=sender&code=${encodeURIComponent(normalizedCode)}` : null,
    useCallback((event) => {
      if (event.type === "job:updated" && event.jobId && event.status) {
        setJobs((prev) => prev.map((job) => (job.id === event.jobId ? { ...job, status: event.status as JobStatus } : job)));
        void refresh();
      } else if (event.type === "host:status") {
        setPrinterReady(Boolean(event.active));
        if (event.hostName) setConnectedHost(event.hostName);
      }
    }, [refresh]),
  );

  useEffect(() => {
    void refresh();
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    const intervalMs = wsConnected ? 15_000 : 3000;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, intervalMs);
    return () => { document.removeEventListener("visibilitychange", onVisible); window.clearInterval(timer); };
  }, [refresh, wsConnected]);

  function onHostCodeChange(value: string) {
    const clean = normalizeHostInput(value);
    setHostCode(clean);
    try {
      if (clean) localStorage.setItem("etp:host_code", clean);
      else localStorage.removeItem("etp:host_code");
    } catch { /* Optional preference storage. */ }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (normalizedCode.length !== 6) {
      setError("Hãy nhập đủ 6 ký tự mã máy chủ.");
      return;
    }
    if (!file) {
      setError("Hãy chọn một tệp để gửi.");
      return;
    }
    setPending(true);
    setError("");
    setMessage("");
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error("Tệp vượt quá giới hạn 20 MB.");
      const base64 = await fileToBase64(file);
      const options = JSON.stringify({ hostCode: normalizedCode, copies, paperSize, orientation, colorMode });
      if (attempt.current?.file !== file || attempt.current.options !== options) attempt.current = { file, options, key: randomId() };
      const created = await apiRequest<{ data: { job: Job } }>("/api/jobs", {
        method: "POST",
        headers: { "Idempotency-Key": attempt.current.key },
        body: JSON.stringify({ hostCode: normalizedCode, fileName: file.name, fileBase64: base64, copies, paperSize, orientation, colorMode }),
      });
      setFile(null);
      attempt.current = null;
      setJobs((prev) => [created.data.job, ...prev.filter((job) => job.id !== created.data.job.id)]);
      setMessage("Đã gửi lệnh in tới máy chủ. Tệp sẽ tự xóa sau 20 phút.");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  const recent = jobs.slice(0, 5);
  const statusLabel = normalizedCode.length < 6
    ? "Chưa nhập mã máy chủ"
    : printerReady
      ? `Đã kết nối: ${connectedHost ?? normalizedCode}`
      : connectedHost
        ? `Máy chủ ${connectedHost} đang ngoại tuyến`
        : "Không tìm thấy mã máy chủ";

  return (
    <section className="page-content">
      <header className="page-header">
        <div><p className="eyebrow">Epson Temp Print</p><h1>Gửi tài liệu in</h1></div>
        <span className={`connection-pill${printerReady ? " is-ready" : ""}`}>
          <span className="connection-dot" aria-hidden="true" />{statusLabel}
        </span>
      </header>

      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {message && <p className="notice notice-success" role="status">{message}</p>}

      <div className="send-grid">
        <form className="panel send-panel" onSubmit={(event) => void submit(event)}>
          <div className="host-connect-box">
            <div className="field-stack">
              <label htmlFor="host-code">Mã máy chủ (6 ký tự từ màn hình Máy chủ)</label>
              <input
                id="host-code"
                className="host-code-input"
                type="text"
                inputMode="text"
                autoComplete="off"
                spellCheck={false}
                maxLength={7}
                placeholder="VD: A7K9Q2"
                value={hostCode}
                onChange={(event) => onHostCodeChange(event.currentTarget.value)}
                required
              />
            </div>
          </div>

          <FileDrop file={file} onFileChange={setFile} />
          <div className="form-grid">
            <div className="field-stack">
              <label htmlFor="copies">Số bản</label>
              <input id="copies" type="number" min="1" max="99" required value={copies} onChange={(event) => setCopies(event.currentTarget.value)} />
            </div>
            <div className="field-stack">
              <label htmlFor="paper-size">Khổ giấy</label>
              <select id="paper-size" value={paperSize} onChange={(event) => setPaperSize(event.currentTarget.value)}><option value="A4">A4</option><option value="Letter">Letter</option></select>
            </div>
            <div className="field-stack">
              <label htmlFor="orientation">Hướng giấy</label>
              <select id="orientation" value={orientation} onChange={(event) => setOrientation(event.currentTarget.value)}><option value="PORTRAIT">Dọc</option><option value="LANDSCAPE">Ngang</option></select>
            </div>
            <div className="field-stack">
              <label htmlFor="color-mode">Chế độ màu</label>
              <select id="color-mode" value={colorMode} onChange={(event) => setColorMode(event.currentTarget.value)}><option value="MONO">Đen trắng</option><option value="COLOR">Màu</option></select>
            </div>
          </div>
          <button className="button button-primary submit-button" type="submit" disabled={pending || !file || !printerReady}>
            {pending ? "Đang gửi…" : "Gửi in"}
          </button>
          <p className="form-footnote">Tệp được xóa tự động sau 20 phút · Máy gửi: {hostName}</p>
        </form>

        <section className="panel recent-panel" aria-labelledby="recent-heading">
          <div className="panel-heading"><h2 id="recent-heading">Lệnh in gần đây</h2></div>
          {recent.length === 0 ? (
            <p className="empty-state">Chưa có lệnh in. Nhập mã máy chủ và chọn một tệp để bắt đầu.</p>
          ) : (
            <div className="job-list">{recent.map((job) => <JobRow key={job.id} job={job} />)}</div>
          )}
        </section>
      </div>
    </section>
  );
}
