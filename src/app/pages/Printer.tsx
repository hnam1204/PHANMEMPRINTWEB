import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest, errorMessage, formatPrintSummary, formatTime, type Job } from "../types";
import { copyText, printerSessionId } from "../device";
import { useHubSocket } from "../realtime";
import { JobPreviewModal } from "../components/JobPreviewModal";
import { JobRow } from "../components/JobRow";
import { StatusBadge } from "../components/StatusBadge";

interface PrinterSyncResponse {
  code: string;
  hostName: string;
  leaseExpiresAt: number;
  queued: number;
  attention: number;
  completedToday: number;
  jobs: Job[];
  claimedJob: Job | null;
}

interface UsbDeviceInfo {
  productName?: string;
  manufacturerName?: string;
  vendorId: number;
  productId: number;
}

interface NavigatorWithUsb extends Navigator {
  usb?: {
    getDevices(): Promise<UsbDeviceInfo[]>;
    requestDevice(options: { filters: { vendorId: number }[] }): Promise<UsbDeviceInfo>;
  };
}

const terminal = new Set(["COMPLETED", "FAILED", "CANCELLED", "EXPIRED"]);

function readBoolPref(key: string, fallback: boolean): boolean {
  try {
    const val = localStorage.getItem(key);
    return val === null ? fallback : val === "1";
  } catch {
    return fallback;
  }
}

function readStringPref(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function isStandaloneMode(): boolean {
  try {
    return window.matchMedia("(display-mode: standalone)").matches;
  } catch {
    return false;
  }
}

function formatUsbPrinter(device: UsbDeviceInfo): string {
  const name = [device.manufacturerName, device.productName].filter(Boolean).join(" ").trim();
  return name || `Epson USB (${device.vendorId.toString(16)}:${device.productId.toString(16)})`;
}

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
  const [overview, setOverview] = useState<PrinterSyncResponse | null>(null);
  const [previewJob, setPreviewJob] = useState<Job | null>(null);
  const [currentJob, setCurrentJob] = useState<Job | null>(null);
  const [documentLoaded, setDocumentLoaded] = useState(false);
  const [autoPrint, setAutoPrint] = useState(() => readBoolPref("etp:auto_print", true));
  const [autoAdvance, setAutoAdvance] = useState(() => readBoolPref("etp:auto_advance", false));
  const [printerLabel, setPrinterLabel] = useState(() => readStringPref("etp:printer_name"));
  const [usbPrinters, setUsbPrinters] = useState<string[]>([]);
  const [standalone] = useState(isStandaloneMode);
  const [busyConflict, setBusyConflict] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const frameRef = useRef<HTMLIFrameElement>(null);
  const pollLock = useRef(false);
  const pendingSync = useRef(false);
  const autoPrintedJobId = useRef<string | null>(null);
  const printingJobRef = useRef<Job | null>(null);
  const registration = useRef<Promise<{ data: { code: string } }> | null>(null);

  const usbSupported = typeof navigator !== "undefined" && Boolean((navigator as NavigatorWithUsb).usb);

  useEffect(() => {
    const usb = (navigator as NavigatorWithUsb).usb;
    if (!usb) return;
    void usb.getDevices().then((devices) => {
      const epsons = devices.filter((d) => d.vendorId === 0x04b8).map(formatUsbPrinter);
      if (epsons.length) {
        setUsbPrinters(epsons);
        setPrinterLabel((prev) => prev || epsons[0]);
      }
    }).catch(() => undefined);
  }, []);

  const syncQueue = useCallback(async () => {
    if (pollLock.current) {
      pendingSync.current = true;
      return;
    }
    pollLock.current = true;
    try {
      do {
        pendingSync.current = false;
        const response = await apiRequest<{ data: PrinterSyncResponse }>("/api/printer/sync", { method: "POST" });
        const data = response.data;
        setOverview(data);
        if (data.code) setHostCode(data.code);
        setReady(true);
        setBusyConflict(false);
        setError("");
        const active = data.claimedJob ?? data.jobs.find((job) => job.status === "PRINTING" || job.status === "CLAIMED") ?? null;
        setCurrentJob((prev) => {
          if (active && prev?.id !== active.id) setDocumentLoaded(false);
          if (!active) setDocumentLoaded(false);
          return active;
        });
      } while (pendingSync.current);
    } catch (cause) {
      setReady(false);
      setBusyConflict((cause as { code?: string })?.code === "PRINTER_BUSY");
      setError(errorMessage(cause));
      await onRefreshDevice().catch(() => undefined);
    } finally {
      pollLock.current = false;
    }
  }, [onRefreshDevice]);

  const wsConnected = useHubSocket(
    ready ? `/api/ws?role=printer&session_id=${encodeURIComponent(printerSessionId)}` : null,
    useCallback((event) => {
      if (event.type === "job:queued" || event.type === "job:updated") {
        void syncQueue();
      } else if (event.type === "job:purged" && event.jobId) {
        const purgedId = event.jobId;
        if (printingJobRef.current?.id === purgedId) {
          printingJobRef.current = null;
        }
        setCurrentJob((prev) => {
          if (prev?.id === purgedId) {
            setDocumentLoaded(false);
            return null;
          }
          return prev;
        });
        setPreviewJob((prev) => (prev?.id === purgedId ? null : prev));
        setOverview((prev) => {
          if (!prev) return prev;
          const jobs = prev.jobs.filter((job) => job.id !== purgedId);
          return jobs.length === prev.jobs.length ? prev : { ...prev, jobs };
        });
        void syncQueue();
      }
    }, [syncQueue]),
  );

  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Math.floor(Date.now() / 1000);
      if (printingJobRef.current && printingJobRef.current.expiresAt <= now) {
        printingJobRef.current = null;
      }
      setCurrentJob((prev) => {
        if (prev && prev.expiresAt <= now) {
          setDocumentLoaded(false);
          return null;
        }
        return prev;
      });
      setPreviewJob((prev) => (prev && prev.expiresAt <= now ? null : prev));
      setOverview((prev) => {
        if (!prev) return prev;
        const jobs = prev.jobs.filter((job) => job.expiresAt > now);
        return jobs.length === prev.jobs.length ? prev : { ...prev, jobs };
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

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
    void syncQueue();
    const intervalMs = wsConnected ? 15_000 : 1500;
    const poller = window.setInterval(() => void syncQueue(), intervalMs);
    const heartbeat = window.setInterval(() => {
      void apiRequest("/api/printer/heartbeat", { method: "POST" }).catch((cause) => {
        setReady(false);
        setError(errorMessage(cause));
        void onRefreshDevice().catch(() => undefined);
      });
    }, 20_000);
    return () => { window.clearInterval(poller); window.clearInterval(heartbeat); };
  }, [ready, wsConnected, syncQueue, onRefreshDevice]);

  const completeAfterPrint = useCallback(async (job: Job) => {
    try {
      await apiRequest(`/api/printer/jobs/${job.id}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "COMPLETED" }),
      });
      printingJobRef.current = null;
      setCurrentJob(null);
      setDocumentLoaded(false);
      setMessage(`Đã tự động đẩy lệnh "${job.fileName}" sang máy in.`);
      await syncQueue();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, [syncQueue]);

  const printCurrentDocument = useCallback(async () => {
    if (!currentJob || currentJob.status !== "CLAIMED" || !documentLoaded || !frameRef.current?.contentWindow) return;
    setPending(true);
    setError("");
    try {
      await apiRequest(`/api/printer/jobs/${currentJob.id}/status`, { method: "POST", body: JSON.stringify({ status: "PRINTING" }) });
      const printingJob: Job = { ...currentJob, status: "PRINTING" };
      printingJobRef.current = printingJob;
      setCurrentJob(printingJob);

      const frameWin = frameRef.current.contentWindow;
      if (autoAdvance) {
        let handled = false;
        const onAfterPrint = () => {
          if (handled) return;
          handled = true;
          frameWin.removeEventListener("afterprint", onAfterPrint);
          window.removeEventListener("afterprint", onAfterPrint);
          if (printingJobRef.current?.id === printingJob.id) {
            void completeAfterPrint(printingJob);
          }
        };
        frameWin.addEventListener("afterprint", onAfterPrint);
        window.addEventListener("afterprint", onAfterPrint);
      }

      frameWin.focus();
      frameWin.print();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }, [currentJob, documentLoaded, autoAdvance, completeAfterPrint]);

  useEffect(() => {
    if (!autoPrint || pending || !currentJob || currentJob.status !== "CLAIMED" || !documentLoaded) return;
    if (autoPrintedJobId.current === currentJob.id) return;
    autoPrintedJobId.current = currentJob.id;
    void printCurrentDocument();
  }, [autoPrint, pending, currentJob, documentLoaded, printCurrentDocument]);

  function toggleAutoPrint(next: boolean) {
    setAutoPrint(next);
    try { localStorage.setItem("etp:auto_print", next ? "1" : "0"); } catch { /* Optional storage. */ }
    if (next) {
      setMessage("Đã bật chế độ tự động in ngay khi nhận lệnh mới.");
    }
  }

  function toggleAutoAdvance(next: boolean) {
    setAutoAdvance(next);
    try { localStorage.setItem("etp:auto_advance", next ? "1" : "0"); } catch { /* Optional storage. */ }
  }

  function savePrinterLabel(value: string) {
    setPrinterLabel(value);
    try { localStorage.setItem("etp:printer_name", value); } catch { /* Optional storage. */ }
  }

  async function scanUsbEpson() {
    const usb = (navigator as NavigatorWithUsb).usb;
    if (!usb) return;
    setError("");
    try {
      const device = await usb.requestDevice({ filters: [{ vendorId: 0x04b8 }] });
      const name = formatUsbPrinter(device);
      setUsbPrinters((prev) => (prev.includes(name) ? prev : [name, ...prev]));
      savePrinterLabel(name);
      setMessage(`Đã nhận diện thiết bị USB: ${name}`);
    } catch (cause) {
      if ((cause as { name?: string })?.name !== "NotFoundError") {
        setError(errorMessage(cause));
      }
    }
  }

  function downloadKioskLauncher() {
    const url = `${window.location.origin}/in?kiosk=1`;
    const script = [
      "@echo off",
      "setlocal",
      `set TARGET_URL=${url}`,
      'if exist "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" (',
      '  start "" "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" --kiosk-printing --app=%TARGET_URL%',
      "  exit /b",
      ")",
      'if exist "%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe" (',
      '  start "" "%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe" --kiosk-printing --app=%TARGET_URL%',
      "  exit /b",
      ")",
      'if exist "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" (',
      '  start "" "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" --kiosk-printing --app=%TARGET_URL%',
      "  exit /b",
      ")",
      'if exist "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" (',
      '  start "" "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" --kiosk-printing --app=%TARGET_URL%',
      "  exit /b",
      ")",
      "echo Khong tim thay Chrome hoac Edge. Hay mo trinh duyet thu cong.",
      "pause",
      "",
    ].join("\r\n");
    const blob = new Blob([script], { type: "application/x-bat" });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = "epson-auto-print.bat";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(objectUrl);
    setMessage("Đã tải epson-auto-print.bat. Nhấp đúp file này trên Windows để in tự động không cần chọn hộp thoại.");
  }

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
      printingJobRef.current = null;
      setCurrentJob(null);
      setDocumentLoaded(false);
      setMessage(status === "COMPLETED" ? "Đã ghi nhận xác nhận hoàn thành." : status === "FAILED" ? "Lệnh đã được đánh dấu thất bại." : "Lệnh được giữ ở trạng thái chưa xác nhận.");
      await syncQueue();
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
      await syncQueue();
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
          <p className="printer-host">{hostName}{printerLabel ? ` · Máy in: ${printerLabel}` : ""}</p>
        </div>
        <div className="printer-header-actions">
          <button
            type="button"
            className={`button button-small auto-mode-btn${autoPrint ? " is-on" : ""}`}
            aria-pressed={autoPrint}
            onClick={() => toggleAutoPrint(!autoPrint)}
          >
            <span className="connection-dot" aria-hidden="true" />
            {autoPrint ? "Tự động in: BẬT" : "Tự động in: TẮT"}
          </button>
          <span className={`printer-pill${ready ? " is-ready" : ""}`}>
            <span className="connection-dot" aria-hidden="true" />
            {ready ? (wsConnected ? "Realtime trực tuyến" : "Đang hoạt động") : "Chưa hoạt động"}
          </span>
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
            <div className="panel-heading">
              <div><p className="eyebrow">ĐANG IN</p><h2 id="current-print-heading">{currentJob?.fileName ?? "Không có lệnh đang in"}</h2></div>
              <div className="printer-heading-right">
                <label className="auto-print-toggle">
                  <input type="checkbox" checked={autoAdvance} onChange={(e) => toggleAutoAdvance(e.currentTarget.checked)} />
                  <span>Tự qua lệnh tiếp sau khi in</span>
                </label>
                {currentJob && <StatusBadge status={currentJob.status} />}
              </div>
            </div>
            {currentJob ? (
              <>
                <p className="current-print-meta">{formatPrintSummary(currentJob)} · gửi từ {currentJob.hostName}</p>
                <div className={`document-frame-wrap${currentJob.colorMode === "MONO" ? " is-mono" : ""}`}>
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
              <div className="stat-item"><span>Đồng bộ lệnh</span><strong className="stat-small">{wsConnected ? "Tức thời (WebSocket)" : "Dự phòng mỗi 1,5 giây"}</strong></div>
            </section>

            <section className="panel kiosk-card" aria-label="Máy in của thiết bị hiện tại">
              <div className="panel-heading">
                <h2>Máy in trên thiết bị này</h2>
                <span className={`badge`}>{standalone ? "Chế độ App/Kiosk" : "Tab thường"}</span>
              </div>
              <div className="field-stack">
                <label htmlFor="local-printer-name">Tên máy in đang dùng (mặc định của Windows)</label>
                <input
                  id="local-printer-name"
                  type="text"
                  placeholder="VD: EPSON L3210 Series (Default Windows)"
                  value={printerLabel}
                  onChange={(e) => savePrinterLabel(e.currentTarget.value)}
                />
              </div>
              {usbPrinters.length > 0 && (
                <p className="kiosk-detected">USB Epson đã nhận: <strong>{usbPrinters.join(", ")}</strong></p>
              )}
              <div className="kiosk-actions">
                {usbSupported && (
                  <button type="button" className="button button-small button-outline" onClick={() => void scanUsbEpson()}>
                    Nhận diện Epson USB
                  </button>
                )}
                <button type="button" className="button button-small button-primary" onClick={downloadKioskLauncher}>
                  Tải file mở In Tự Động (.bat)
                </button>
              </div>
              <p className="kiosk-note">
                Do bảo mật trình duyệt không tự đọc danh sách máy in Windows. Đặt Epson làm <strong>máy in mặc định</strong> trên Windows rồi chạy file <code>.bat</code> trên để bỏ qua hoàn toàn hộp thoại chọn máy in thủ công.
              </p>
            </section>

            <section className="panel printer-log">
              <div className="panel-heading"><h2>Nhật ký gần đây</h2></div>
              {activeJobs.length === 0 ? <p className="empty-state">Chưa có lệnh in.</p> : (
                <div className="job-list">{activeJobs.slice(0, 6).map((job) => <JobRow
                  key={job.id}
                  job={job}
                  actions={(
                    <div className="job-action-group">
                      <button type="button" className="button button-small button-subtle" onClick={() => setPreviewJob(job)}>Xem bản in</button>
                      {job.status === "UNCERTAIN" && (
                        <>
                          <button className="button button-small button-outline" disabled={pending} onClick={() => void resolveUncertain(job.id, "COMPLETED")}>Xác nhận đã in</button>
                          <button className="button button-small button-danger" disabled={pending} onClick={() => void resolveUncertain(job.id, "FAILED")}>Xác nhận chưa in</button>
                        </>
                      )}
                    </div>
                  )}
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
      {previewJob && <JobPreviewModal job={previewJob} role="printer" onClose={() => setPreviewJob(null)} />}
    </main>
  );
}
