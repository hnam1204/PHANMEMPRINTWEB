import { useEffect, useRef, useState } from "react";
import { FileDrop } from "../components/FileDrop";
import { JobRow } from "../components/JobRow";
import { apiRequest, errorMessage, type Job } from "../types";
import { randomId } from "../device";

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunkSize = 24_576;
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    parts.push(btoa(String.fromCharCode(...chunk)));
  }
  return parts.join("");
}

export function Send({ hostName, onPrinter }: { hostName: string; onPrinter: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [copies, setCopies] = useState("1");
  const [paperSize, setPaperSize] = useState("A4");
  const [orientation, setOrientation] = useState("PORTRAIT");
  const [colorMode, setColorMode] = useState("MONO");
  const [jobs, setJobs] = useState<Job[]>([]);
  const [printerReady, setPrinterReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const attempt = useRef<{ file: File; options: string; key: string } | null>(null);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const [jobResponse, printerResponse] = await Promise.all([
          apiRequest<{ data: { jobs: Job[] } }>("/api/jobs"),
          apiRequest<{ data: { active: boolean; printer_host: string | null } }>("/api/status"),
        ]);
        if (active) {
          setJobs(jobResponse.data.jobs);
          setPrinterReady(Boolean(printerResponse?.data.active));
          setError("");
        }
      } catch (cause) {
        if (active) setError(errorMessage(cause));
      }
    };
    void refresh();
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 5000);
    return () => { active = false; document.removeEventListener("visibilitychange", onVisible); window.clearInterval(timer); };
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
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
      const options = JSON.stringify({ copies, paperSize, orientation, colorMode });
      if (attempt.current?.file !== file || attempt.current.options !== options) attempt.current = { file, options, key: randomId() };
      await apiRequest("/api/jobs", {
        method: "POST",
        headers: { "Idempotency-Key": attempt.current.key },
        body: JSON.stringify({ fileName: file.name, fileBase64: base64, copies, paperSize, orientation, colorMode }),
      });
      setFile(null);
      attempt.current = null;
      setMessage("Đã gửi lệnh in. Tệp sẽ tự xóa sau 20 phút.");
      const refreshed = await apiRequest<{ data: { jobs: Job[] } }>("/api/jobs");
      setJobs(refreshed.data.jobs);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  const recent = jobs.slice(0, 5);

  return (
    <section className="page-content">
      <header className="page-header">
        <div><p className="eyebrow">Epson Temp Print</p><h1>Gửi tài liệu in</h1></div>
        <button className={`connection-pill${printerReady ? " is-ready" : ""}`} onClick={onPrinter}>
          <span className="connection-dot" aria-hidden="true" />{printerReady ? "Máy in sẵn sàng" : "Máy in chưa hoạt động"}
        </button>
      </header>

      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {message && <p className="notice notice-success" role="status">{message}</p>}

      <div className="send-grid">
        <form className="panel send-panel" onSubmit={(event) => void submit(event)}>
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
          <button className="button button-primary submit-button" type="submit" disabled={pending || !file}>
            {pending ? "Đang gửi…" : "Gửi in"}
          </button>
          <p className="form-footnote">Tệp được xóa tự động sau 20 phút · Máy gửi: {hostName}</p>
        </form>

        <section className="panel recent-panel" aria-labelledby="recent-heading">
          <div className="panel-heading"><h2 id="recent-heading">Lệnh in gần đây</h2></div>
          {recent.length === 0 ? (
            <p className="empty-state">Chưa có lệnh in. Chọn một tệp để bắt đầu.</p>
          ) : (
            <div className="job-list">{recent.map((job) => <JobRow key={job.id} job={job} />)}</div>
          )}
        </section>
      </div>
    </section>
  );
}
