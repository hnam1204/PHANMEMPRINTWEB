import { useCallback, useEffect, useRef, useState } from "react";
import { subscribeSecondTick } from "../components/Countdown";
import { DeviceNameBadge } from "../components/DeviceNameBadge";
import { FileDrop } from "../components/FileDrop";
import { JobPreviewModal } from "../components/JobPreviewModal";
import { JobRow } from "../components/JobRow";
import { useHubSocket } from "../realtime";
import { ensureNotificationPermission, jobOutcomeNotice, sendDesktopNotification, supportsBrowserNotifications, type OutcomeNotice } from "../notifications";
import { apiRequest, errorMessage, fileToBase64, formatBytes, type HostPrinterOption, type Job, type JobStatus, type PrintSettings } from "../types";
import { isTouchAppleDevice, randomId, supportsInlinePdfIframe } from "../device";

type JobFilter = "all" | "active" | "done";

const ACTIVE_STATUSES = new Set<JobStatus>(["QUEUED", "CLAIMED", "PRINTING", "UNCERTAIN"]);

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

export function Send({
  hostName,
  initialHostCode = "",
  onChangeRole,
  onRefreshDevice,
}: {
  hostName: string;
  initialHostCode?: string;
  onChangeRole: () => void;
  onRefreshDevice?: () => Promise<void>;
}) {
  const [hostCode, setHostCode] = useState(() => savedHostCode(initialHostCode));
  const [connectedHost, setConnectedHost] = useState<string | null>(null);
  const [printerReady, setPrinterReady] = useState(false);
  const [statusLoading, setStatusLoading] = useState(false);
  const [hostPrinters, setHostPrinters] = useState<HostPrinterOption[]>([]);
  const [selectedPrinter, setSelectedPrinter] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const [copies, setCopies] = useState("1");
  const [paperSize, setPaperSize] = useState<PrintSettings["paperSize"]>("A4");
  const [orientation, setOrientation] = useState<"PORTRAIT" | "LANDSCAPE">("PORTRAIT");
  const [colorMode, setColorMode] = useState<"MONO" | "COLOR">("COLOR");
  const [pageRange, setPageRange] = useState<PrintSettings["pageRange"]>("all");
  const [pageRangeText, setPageRangeText] = useState("");
  const [pagesPerSheet, setPagesPerSheet] = useState<PrintSettings["pagesPerSheet"]>(1);
  const [margin, setMargin] = useState<PrintSettings["margin"]>("default");
  const [marginMm, setMarginMm] = useState("10");
  const [scaleMode, setScaleMode] = useState<PrintSettings["scaleMode"]>("default");
  const [scalePercent, setScalePercent] = useState("100");
  const [duplex, setDuplex] = useState<PrintSettings["duplex"]>("one-sided");
  const [moreOpen, setMoreOpen] = useState(false);

  const [jobs, setJobs] = useState<Job[]>([]);
  const [jobFilter, setJobFilter] = useState<JobFilter>("all");
  const [previewJob, setPreviewJob] = useState<Job | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [outcomeNotice, setOutcomeNotice] = useState<Pick<OutcomeNotice, "tone" | "text"> | null>(null);
  const [notifyEnabled, setNotifyEnabled] = useState(() => {
    try { return localStorage.getItem("etp:notify") !== "0"; } catch { return true; }
  });
  const attempt = useRef<{ file: File; options: string; key: string } | null>(null);
  const knownStatusesRef = useRef<Map<string, JobStatus> | null>(null);
  const hostSnapshotRef = useRef<{ code: string; ready: boolean; host: string | null } | null>(null);

  const normalizedCode = normalizeHostInput(hostCode);

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const refresh = useCallback(async () => {
    if (normalizedCode.length === 6 && hostSnapshotRef.current?.code !== normalizedCode) {
      setStatusLoading(true);
    }
    try {
      const jobsReq = apiRequest<{ data: { jobs: Job[] } }>("/api/jobs");
      const statusReq = normalizedCode.length === 6
        ? apiRequest<{ data: { active: boolean; printer_host: string | null; printers?: HostPrinterOption[] } }>(`/api/status?code=${encodeURIComponent(normalizedCode)}`)
        : Promise.resolve(null);
      const [jobResponse, statusResponse] = await Promise.all([jobsReq, statusReq]);
      if (knownStatusesRef.current === null) {
        const seeded = new Map<string, JobStatus>();
        for (const item of jobResponse.data.jobs) seeded.set(item.id, item.status);
        knownStatusesRef.current = seeded;
      }
      setJobs(jobResponse.data.jobs);
      if (statusResponse) {
        const nextReady = Boolean(statusResponse.data.active);
        const nextHost = statusResponse.data.printer_host;
        const nextPrinters = Array.isArray(statusResponse.data.printers) ? statusResponse.data.printers : [];
        const prevHost = hostSnapshotRef.current;
        if (prevHost && prevHost.code === normalizedCode && prevHost.ready && !nextReady) {
          const text = nextHost
            ? `Máy chủ ${nextHost} vừa ngừng hoạt động hoặc mất kết nối.`
            : "Mã máy chủ hiện tại đã đổi hoặc hết hiệu lực. Hãy nhập mã mới trên màn hình Máy chủ.";
          setOutcomeNotice({ tone: "warning", text });
          if (notifyEnabled) {
            sendDesktopNotification({ title: "Cập nhật từ máy chủ", text, tag: "etp-host-offline" });
          }
        }
        hostSnapshotRef.current = { code: normalizedCode, ready: nextReady, host: nextHost };
        setPrinterReady(nextReady);
        setConnectedHost(nextHost);
        setHostPrinters(nextPrinters);
      } else {
        hostSnapshotRef.current = null;
        setPrinterReady(false);
        setConnectedHost(null);
        setHostPrinters([]);
      }
      setError("");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setStatusLoading(false);
    }
  }, [normalizedCode, notifyEnabled]);

  const wsConnected = useHubSocket(
    normalizedCode.length === 6 && printerReady ? `/api/ws?role=sender&code=${encodeURIComponent(normalizedCode)}` : null,
    useCallback((event) => {
      if (event.type === "job:updated" && event.jobId && event.status) {
        let found = false;
        setJobs((prev) => prev.map((job) => {
          if (job.id !== event.jobId) return job;
          found = true;
          return { ...job, status: event.status as JobStatus };
        }));
        if (!found) void refresh();
      } else if (event.type === "job:purged" && event.jobId) {
        setJobs((prev) => prev.filter((job) => job.id !== event.jobId));
        setPreviewJob((prev) => (prev && prev.id === event.jobId ? null : prev));
      } else if (event.type === "host:printers" && Array.isArray(event.printers)) {
        setHostPrinters(event.printers);
      } else if (event.type === "host:status") {
        setPrinterReady(Boolean(event.active));
        if (event.hostName) setConnectedHost(event.hostName);
        if (event.active === false) {
          void refresh();
        }
      }
    }, [refresh]),
  );

  useEffect(() => {
    return subscribeSecondTick((now) => {
      setJobs((prev) => {
        const next = prev.filter((job) => job.expiresAt > now);
        return next.length === prev.length ? prev : next;
      });
      setPreviewJob((prev) => (prev && prev.expiresAt <= now ? null : prev));
    });
  }, []);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(""), 4500);
    return () => window.clearTimeout(timer);
  }, [message]);

  useEffect(() => {
    if (!outcomeNotice) return;
    const delay = outcomeNotice.tone === "success" ? 5000 : 9000;
    const timer = window.setTimeout(() => setOutcomeNotice(null), delay);
    return () => window.clearTimeout(timer);
  }, [outcomeNotice]);

  useEffect(() => {
    const known = knownStatusesRef.current;
    if (!known) return;
    let latestNotice: OutcomeNotice | null = null;
    for (const job of jobs) {
      const prevStatus = known.get(job.id);
      known.set(job.id, job.status);
      const notice = jobOutcomeNotice(job, prevStatus, connectedHost);
      if (notice) {
        latestNotice = notice;
        if (notifyEnabled) sendDesktopNotification(notice);
      }
    }
    if (latestNotice) {
      setMessage("");
      setOutcomeNotice({ tone: latestNotice.tone, text: latestNotice.text });
    }
  }, [jobs, connectedHost, notifyEnabled]);

  useEffect(() => {
    if (hostPrinters.length === 0) {
      setSelectedPrinter("");
      return;
    }
    if (!selectedPrinter || !hostPrinters.some((item) => item.name === selectedPrinter)) {
      setSelectedPrinter(hostPrinters.find((item) => item.isDefault)?.name ?? hostPrinters[0].name);
    }
  }, [hostPrinters, selectedPrinter]);

  useEffect(() => {
    void refresh();
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    const intervalMs = wsConnected ? 20_000 : 3000;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, intervalMs);
    return () => { document.removeEventListener("visibilitychange", onVisible); window.clearInterval(timer); };
  }, [refresh, wsConnected]);

  function onHostCodeChange(value: string) {
    const clean = normalizeHostInput(value);
    hostSnapshotRef.current = null;
    setHostCode(clean);
    try {
      if (clean) localStorage.setItem("etp:host_code", clean);
      else localStorage.removeItem("etp:host_code");
    } catch { /* Optional preference storage. */ }
  }

  async function toggleNotifications() {
    setError("");
    if (notifyEnabled && (!supportsBrowserNotifications() || Notification.permission !== "default")) {
      setNotifyEnabled(false);
      try { localStorage.setItem("etp:notify", "0"); } catch { /* Optional preference storage. */ }
      setMessage("Đã tắt thông báo trình duyệt. Trang vẫn hiện kết quả khi bạn mở xem.");
      return;
    }
    const perm = await ensureNotificationPermission();
    setNotifyEnabled(true);
    try { localStorage.setItem("etp:notify", "1"); } catch { /* Optional preference storage. */ }
    if (perm === "denied") {
      setError("Trình duyệt đang chặn thông báo desktop (hãy bật lại ở biểu tượng ổ khóa thanh địa chỉ).");
    } else if (perm === "granted") {
      setMessage("Đã bật thông báo khi in xong hoặc lỗi in (ngay cả khi bạn chuyển tab).");
    } else {
      setMessage("Đã bật thông báo ngay trong trang.");
    }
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
    if (pageRange === "custom" && !pageRangeText.trim()) {
      setError("Hãy nhập khoảng trang cần in (ví dụ: 1-3, 5).");
      return;
    }
    setPending(true);
    setError("");
    setMessage("");
    setOutcomeNotice(null);
    if (notifyEnabled && supportsBrowserNotifications() && Notification.permission === "default") {
      void ensureNotificationPermission();
    }
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error("Tệp vượt quá giới hạn 20 MB.");
      const base64 = await fileToBase64(file);
      const printSettings: PrintSettings = {
        ...(selectedPrinter ? { printerName: selectedPrinter } : {}),
        paperSize,
        pageRange,
        pageRangeText: pageRange === "custom" ? pageRangeText.trim() : "",
        pagesPerSheet,
        margin,
        marginMm: Math.min(50, Math.max(0, Number(marginMm) || 10)),
        scaleMode,
        scalePercent: Math.min(200, Math.max(25, Number(scalePercent) || 100)),
        duplex,
      };
      const options = JSON.stringify({ hostCode: normalizedCode, copies, paperSize, orientation, colorMode, printSettings });
      if (attempt.current?.file !== file || attempt.current.options !== options) attempt.current = { file, options, key: randomId() };
      const created = await apiRequest<{ data: { job: Job } }>("/api/jobs", {
        method: "POST",
        headers: { "Idempotency-Key": attempt.current.key },
        body: JSON.stringify({
          hostCode: normalizedCode,
          fileName: file.name,
          fileBase64: base64,
          copies,
          paperSize,
          orientation,
          colorMode,
          printSettings,
        }),
      });
      setFile(null);
      attempt.current = null;
      setJobs((prev) => [created.data.job, ...prev.filter((job) => job.id !== created.data.job.id)]);
      setMessage("Đã gửi lệnh in tới máy chủ. Tự động xóa sau 5 phút.");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  async function cancelJob(id: string) {
    setCancellingId(id);
    setError("");
    try {
      await apiRequest(`/api/jobs/${id}/cancel`, { method: "POST" });
      setJobs((prev) => prev.map((job) => (job.id === id ? { ...job, status: "CANCELLED" } : job)));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setCancellingId(null);
    }
  }

  const activeCount = jobs.filter((job) => ACTIVE_STATUSES.has(job.status)).length;
  const doneCount = jobs.length - activeCount;
  const visibleJobs = jobFilter === "all"
    ? jobs
    : jobs.filter((job) => (jobFilter === "active" ? ACTIVE_STATUSES.has(job.status) : !ACTIVE_STATUSES.has(job.status)));

  const statusLabel = normalizedCode.length < 6
    ? "Chưa nhập mã máy chủ"
    : statusLoading
      ? "Đang kiểm tra kết nối…"
      : printerReady
        ? `Trực tuyến: ${connectedHost ?? normalizedCode}`
        : connectedHost
          ? `Máy chủ ${connectedHost} đang ngoại tuyến`
          : "Không tìm thấy mã máy chủ";

  const sheetClass = [
    "ctrlp-sheet",
    orientation === "LANDSCAPE" ? "is-landscape" : "is-portrait",
    colorMode === "MONO" ? "is-mono" : "",
    `margin-${margin}`,
    `pps-${pagesPerSheet}`,
    scaleMode === "fit-page" || scaleMode === "fit-printable" ? "scale-fit" : "",
  ].filter(Boolean).join(" ");

  return (
    <main className="single-page">
      <header className="role-topbar">
        <div className="role-topbar-title">
          <div className="brand-logo-badge">
            <img src="/nhn-logo.png" alt="NHN Software Engineer" width={72} height={50} />
          </div>
          <div>
            <p className="eyebrow">NHN · Epson Temp Print · Máy con</p>
            <h1>Gửi & theo dõi lệnh in</h1>
            <div className="topbar-meta"><DeviceNameBadge hostName={hostName} onUpdated={onRefreshDevice} /></div>
          </div>
        </div>
        <div className="role-topbar-actions">
          <button
            type="button"
            className={`button button-small auto-mode-btn${notifyEnabled ? " is-on" : ""}`}
            aria-pressed={notifyEnabled}
            onClick={() => void toggleNotifications()}
          >
            <span className="connection-dot" aria-hidden="true" />
            {notifyEnabled ? "Thông báo: BẬT" : "Thông báo: TẮT"}
          </button>
          <span className={`connection-pill${printerReady ? " is-ready" : ""}`}>
            <span className="connection-dot" aria-hidden="true" />
            {statusLabel}
          </span>
          <button type="button" className="button button-small button-subtle" onClick={onChangeRole}>Đổi vai trò</button>
        </div>
      </header>

      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {outcomeNotice && (
        <div className={`notice notice-${outcomeNotice.tone}`} role={outcomeNotice.tone === "error" ? "alert" : "status"}>
          <span>{outcomeNotice.text}</span>
          <button type="button" className="button button-small button-subtle" onClick={() => setOutcomeNotice(null)}>Đóng</button>
        </div>
      )}
      {message && <p className="notice notice-success" role="status">{message}</p>}

      <section className="panel host-code-banner sender-connect-banner" aria-label="Mã kết nối máy chủ">
        <div className="host-code-main">
          <label htmlFor="host-code" className="eyebrow">Mã kết nối máy chủ</label>
          <p>Nhập mã 6 ký tự trên màn hình <strong>Máy chủ</strong> để liên kết tới máy in.</p>
        </div>
        <div className="sender-connect-controls">
          <input
            id="host-code"
            className="host-code-input sender-code-input"
            type="text"
            inputMode="text"
            autoComplete="off"
            spellCheck={false}
            maxLength={7}
            placeholder="MÃ 6 KÝ TỰ"
            value={hostCode}
            onChange={(event) => onHostCodeChange(event.currentTarget.value)}
            required
          />
          {hostCode && (
            <button type="button" className="button button-small button-subtle" onClick={() => onHostCodeChange("")}>
              Đổi mã
            </button>
          )}
        </div>
      </section>

      <div className="ctrlp-shell">
        <section className="panel ctrlp-preview-panel" aria-label="Xem trước bản in">
          {!file || !previewUrl ? (
            <div className="ctrlp-empty-preview">
              <FileDrop file={file} onFileChange={setFile} />
            </div>
          ) : (
            <>
              <div className="ctrlp-preview-bar">
                <div className="ctrlp-preview-meta">
                  <strong>{file.name}</strong>
                  <span>{formatBytes(file.size)} · {paperSize} · {orientation === "PORTRAIT" ? "Khổ dọc" : "Khổ ngang"} · {colorMode === "MONO" ? "Đen trắng" : "Màu"}</span>
                </div>
                <div className="ctrlp-preview-bar-actions">
                  {file.type === "application/pdf" && isTouchAppleDevice() && (
                    <a className="button button-small button-subtle" href={previewUrl} target="_blank" rel="noopener noreferrer">
                      Mở toàn trang
                    </a>
                  )}
                  <button type="button" className="button button-small button-outline" onClick={() => setFile(null)}>Đổi tệp</button>
                </div>
              </div>
              <div className="ctrlp-stage">
                <div className={sheetClass}>
                  {file.type === "application/pdf" && !supportsInlinePdfIframe() ? (
                    <div className="file-sheet-preview">
                      <span className="file-ext-pill">PDF</span>
                      <strong>{file.name}</strong>
                      <p>{formatBytes(file.size)} · Trình duyệt di động này không xem PDF trực tiếp trong khung.</p>
                      <a className="button button-small button-primary" href={previewUrl} target="_blank" rel="noopener noreferrer">
                        Mở xem trước PDF
                      </a>
                    </div>
                  ) : file.type === "application/pdf" || file.type === "text/plain" || file.type === "text/csv" ? (
                    <iframe className="ctrlp-pdf-frame" src={`${previewUrl}#toolbar=0&navpanes=0`} title={`Xem trước ${file.name}`} />
                  ) : file.type.startsWith("image/") && file.type !== "image/svg+xml" ? (
                    <div className="ctrlp-nup-grid">
                      {Array.from({ length: pagesPerSheet }, (_, index) => (
                        <div key={index} className="ctrlp-nup-cell">
                          <img className="ctrlp-img-preview" src={previewUrl} alt={`Xem trước ${file.name}`} />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="file-sheet-preview">
                      <span className="file-ext-pill">{(file.name.split(".").pop() ?? "FILE").toUpperCase().slice(0, 8)}</span>
                      <strong>{file.name}</strong>
                      <p>{formatBytes(file.size)} · Sẵn sàng gửi nguyên bản tới máy chủ để mở và in.</p>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </section>

        <form className="panel ctrlp-sidebar" onSubmit={(event) => void submit(event)}>
          <div className="panel-heading">
            <h2>Thiết lập in</h2>
            <span className="ctrlp-summary-tag">{copies} bản · {paperSize}</span>
          </div>

          <div className="ctrlp-row">
            <label htmlFor="target-printer">Loại máy in</label>
            {hostPrinters.length > 0 ? (
              <select id="target-printer" value={selectedPrinter} onChange={(e) => setSelectedPrinter(e.currentTarget.value)}>
                {hostPrinters.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name}{item.isDefault ? " (Mặc định)" : ""}{item.status && item.status !== "Sẵn sàng" ? ` · ${item.status}` : ""}
                  </option>
                ))}
              </select>
            ) : (
              <select id="target-printer" disabled value="">
                <option value="">{printerReady ? "Mặc định tại máy chủ" : "Chưa kết nối máy chủ"}</option>
              </select>
            )}
          </div>

          <div className="ctrlp-row">
            <label htmlFor="page-range">Trang</label>
            <select id="page-range" value={pageRange} onChange={(e) => setPageRange(e.currentTarget.value as PrintSettings["pageRange"])}>
              <option value="all">Tất cả</option>
              <option value="odd">Chỉ trang lẻ</option>
              <option value="even">Chỉ trang chẵn</option>
              <option value="custom">Tùy chỉnh</option>
            </select>
          </div>
          {pageRange === "custom" && (
            <div className="ctrlp-row">
              <label htmlFor="page-range-text">Số trang</label>
              <input
                id="page-range-text"
                type="text"
                placeholder="VD: 1-3, 5"
                value={pageRangeText}
                onChange={(e) => setPageRangeText(e.currentTarget.value)}
                required
              />
            </div>
          )}

          <div className="ctrlp-row">
            <label htmlFor="orientation">Bố cục</label>
            <select id="orientation" value={orientation} onChange={(e) => setOrientation(e.currentTarget.value as "PORTRAIT" | "LANDSCAPE")}>
              <option value="PORTRAIT">Khổ dọc</option>
              <option value="LANDSCAPE">Khổ ngang</option>
            </select>
          </div>

          <div className="ctrlp-row">
            <label htmlFor="copies">Số bản</label>
            <input id="copies" type="number" min="1" max="99" required value={copies} onChange={(e) => setCopies(e.currentTarget.value)} />
          </div>

          <div className="ctrlp-row">
            <label htmlFor="color-mode">Màu</label>
            <select id="color-mode" value={colorMode} onChange={(e) => setColorMode(e.currentTarget.value as "MONO" | "COLOR")}>
              <option value="COLOR">Màu</option>
              <option value="MONO">Đen trắng</option>
            </select>
          </div>

          <div className="ctrlp-row">
            <label htmlFor="duplex">In hai mặt</label>
            <select id="duplex" value={duplex} onChange={(e) => setDuplex(e.currentTarget.value as PrintSettings["duplex"])}>
              <option value="one-sided">Một mặt</option>
              <option value="long-edge">Lật trên cạnh dài</option>
              <option value="short-edge">Lật trên cạnh ngắn</option>
            </select>
          </div>

          <button type="button" className="ctrlp-more-toggle" aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}>
            <span>Chế độ cài đặt khác</span>
            <span>{moreOpen ? "▲" : "▼"}</span>
          </button>

          {moreOpen && (
            <div className="ctrlp-more-group">
              <div className="ctrlp-row">
                <label htmlFor="paper-size">Khổ giấy</label>
                <select id="paper-size" value={paperSize} onChange={(e) => setPaperSize(e.currentTarget.value as PrintSettings["paperSize"])}>
                  <option value="A4">A4</option>
                  <option value="A3">A3</option>
                  <option value="A5">A5</option>
                  <option value="Letter">Letter</option>
                  <option value="Legal">Legal</option>
                </select>
              </div>

              <div className="ctrlp-row">
                <label htmlFor="pages-per-sheet">Số trang / tờ</label>
                <select id="pages-per-sheet" value={pagesPerSheet} onChange={(e) => setPagesPerSheet(Number(e.currentTarget.value) as PrintSettings["pagesPerSheet"])}>
                  <option value={1}>1</option>
                  <option value={2}>2</option>
                  <option value={4}>4</option>
                  <option value={6}>6</option>
                  <option value={9}>9</option>
                </select>
              </div>

              <div className="ctrlp-row">
                <label htmlFor="margin-mode">Lề</label>
                <select id="margin-mode" value={margin} onChange={(e) => setMargin(e.currentTarget.value as PrintSettings["margin"])}>
                  <option value="default">Mặc định</option>
                  <option value="none">Không có</option>
                  <option value="minimum">Tối thiểu</option>
                  <option value="custom">Tùy chỉnh</option>
                </select>
              </div>
              {margin === "custom" && (
                <div className="ctrlp-row">
                  <label htmlFor="margin-mm">Cỡ lề (mm)</label>
                  <input id="margin-mm" type="number" min="0" max="50" value={marginMm} onChange={(e) => setMarginMm(e.currentTarget.value)} />
                </div>
              )}

              <div className="ctrlp-row">
                <label htmlFor="scale-mode">Tỷ lệ</label>
                <select id="scale-mode" value={scaleMode} onChange={(e) => setScaleMode(e.currentTarget.value as PrintSettings["scaleMode"])}>
                  <option value="default">Mặc định</option>
                  <option value="fit-printable">Vừa với vùng có thể in</option>
                  <option value="fit-page">Vừa với trang</option>
                  <option value="custom">Tùy chỉnh (%)</option>
                </select>
              </div>
              {scaleMode === "custom" && (
                <div className="ctrlp-row">
                  <label htmlFor="scale-percent">Phần trăm (%)</label>
                  <input id="scale-percent" type="number" min="25" max="200" value={scalePercent} onChange={(e) => setScalePercent(e.currentTarget.value)} />
                </div>
              )}
            </div>
          )}

          <div className="ctrlp-footer-actions">
            <button className="button button-primary" type="submit" disabled={pending || !file || !printerReady}>
              {pending ? "Đang gửi…" : "Gửi in"}
            </button>
            <button className="button button-outline" type="button" disabled={!file || pending} onClick={() => setFile(null)}>
              Hủy tệp
            </button>
          </div>
          <p className="form-footnote">Tự động xóa sạch sau 5 phút. Các thông số in nâng cao được gửi kèm để máy chủ kiểm tra trước khi in.</p>
        </form>
      </div>

      <section className="panel recent-panel ctrlp-recent" aria-labelledby="jobs-heading">
        <div className="panel-heading panel-heading-wrap">
          <div>
            <h2 id="jobs-heading">Hàng đợi & lệnh in ({jobs.length})</h2>
          </div>
          <div className="filter-tabs" role="tablist" aria-label="Lọc trạng thái lệnh in">
            <button type="button" role="tab" aria-selected={jobFilter === "all"} className={`filter-tab${jobFilter === "all" ? " is-active" : ""}`} onClick={() => setJobFilter("all")}>
              Tất cả ({jobs.length})
            </button>
            <button type="button" role="tab" aria-selected={jobFilter === "active"} className={`filter-tab${jobFilter === "active" ? " is-active" : ""}`} onClick={() => setJobFilter("active")}>
              Đang xử lý ({activeCount})
            </button>
            <button type="button" role="tab" aria-selected={jobFilter === "done"} className={`filter-tab${jobFilter === "done" ? " is-active" : ""}`} onClick={() => setJobFilter("done")}>
              Hoàn tất ({doneCount})
            </button>
            <button type="button" className="button button-small button-subtle" onClick={() => void refresh()}>
              Làm mới
            </button>
          </div>
        </div>
        {visibleJobs.length === 0 ? (
          <p className="empty-state">
            {jobs.length === 0
              ? "Chưa có lệnh in nào trong 5 phút gần đây."
              : "Không có lệnh in phù hợp bộ lọc này."}
          </p>
        ) : (
          <div className="job-list">
            {visibleJobs.map((job) => (
              <JobRow
                key={job.id}
                job={job}
                actions={(
                  <div className="job-action-group">
                    <button type="button" className="button button-small button-outline" onClick={() => setPreviewJob(job)}>Xem bản in</button>
                    {job.status === "QUEUED" && (
                      <button
                        type="button"
                        className="button button-small button-danger"
                        disabled={cancellingId === job.id}
                        onClick={() => void cancelJob(job.id)}
                      >
                        {cancellingId === job.id ? "Đang hủy…" : "Hủy lệnh"}
                      </button>
                    )}
                  </div>
                )}
              />
            ))}
          </div>
        )}
      </section>
      {previewJob && <JobPreviewModal job={previewJob} role="sender" onClose={() => setPreviewJob(null)} />}
    </main>
  );
}
