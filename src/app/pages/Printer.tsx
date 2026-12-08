import { useCallback, useEffect, useRef, useState } from "react";
import { isBrowserPrintable } from "../../shared/magic";
import { subscribeSecondTick } from "../components/Countdown";
import { DeviceNameBadge } from "../components/DeviceNameBadge";
import { FileDrop } from "../components/FileDrop";
import { JobPreviewModal } from "../components/JobPreviewModal";
import { JobRow } from "../components/JobRow";
import { StatusBadge } from "../components/StatusBadge";
import { copyText, printerSessionId, randomId } from "../device";
import { useHubSocket } from "../realtime";
import { ensureNotificationPermission, formatSenderDeviceMeta, jobQueuedNotice, sendDesktopNotification, senderConnectNotice, supportsBrowserNotifications, type OutcomeNotice } from "../notifications";
import { apiRequest, errorMessage, fileToBase64, formatPrintSummary, formatTime, isNetworkError, remainingLabel, type ConnectedSenderInfo, type HostPrinterOption, type Job, type PrintSettings } from "../types";

const LOCAL_BRIDGE_URL = "http://127.0.0.1:47123";

function getBridgeToken(): string {
  try {
    return sessionStorage.getItem("etp:bridge_token") ?? "";
  } catch {
    return "";
  }
}

function readStoredPrinters(): HostPrinterOption[] {
  try {
    const raw = localStorage.getItem("etp:host_printers");
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((p): p is HostPrinterOption => Boolean(p && typeof p.name === "string")) : [];
  } catch {
    return [];
  }
}

async function fetchLocalBridgePrinters(): Promise<HostPrinterOption[] | null> {
  const token = getBridgeToken();
  if (!token) return null;
  try {
    const res = await fetch(`${LOCAL_BRIDGE_URL}/printers`, {
      cache: "no-store",
      headers: { "X-Bridge-Token": token },
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { printers?: HostPrinterOption[] };
    return Array.isArray(body.printers) ? body.printers : [];
  } catch {
    return null;
  }
}

async function selectLocalBridgePrinter(name: string): Promise<boolean> {
  const token = getBridgeToken();
  if (!token) return false;
  try {
    const res = await fetch(`${LOCAL_BRIDGE_URL}/select-printer`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bridge-Token": token,
      },
      body: JSON.stringify({ name }),
      signal: AbortSignal.timeout(700),
    });
    if (!res.ok) return false;
    const body = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    return body?.ok === true;
  } catch {
    return false;
  }
}

async function sendLocalBridgeNotification(title: string, text: string): Promise<boolean> {
  const token = getBridgeToken();
  if (!token) return false;
  try {
    const res = await fetch(`${LOCAL_BRIDGE_URL}/notify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bridge-Token": token,
      },
      body: JSON.stringify({ title, text }),
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return false;
    const body = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    return body?.ok === true;
  } catch {
    return false;
  }
}

function hasCustomDriverOptions(job: Job): boolean {
  const s = job.printSettings;
  if (job.copies > 1 || job.orientation !== "PORTRAIT") return true;
  if (!s) return false;
  return (
    s.paperSize !== "A4"
    || s.pageRange !== "all"
    || s.pagesPerSheet > 1
    || s.duplex !== "one-sided"
    || s.scaleMode !== "default"
  );
}

function encodePowerShellBase64(script: string): string {
  const bytes = new Uint8Array(script.length * 2);
  for (let i = 0; i < script.length; i += 1) {
    const code = script.charCodeAt(i);
    bytes[i * 2] = code & 0xff;
    bytes[i * 2 + 1] = code >> 8;
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

interface PrinterSyncResponse {
  code: string;
  hostName: string;
  leaseExpiresAt: number;
  queued: number;
  attention: number;
  completedToday: number;
  connectedSenders: number;
  senders?: ConnectedSenderInfo[];
  idleRotateAt?: number | null;
  printers?: HostPrinterOption[];
  jobs: Job[];
  claimedJob: Job | null;
}

interface FloatingToast {
  id: string;
  tone: OutcomeNotice["tone"];
  title: string;
  text: string;
}

type PrinterJobFilter = "active" | "all";
const TERMINAL_STATUSES = new Set(["COMPLETED", "FAILED", "CANCELLED", "EXPIRED"]);

function readBoolPref(key: string, fallback: boolean): boolean {
  try {
    const val = localStorage.getItem(key);
    return val === null ? fallback : val === "1";
  } catch {
    return fallback;
  }
}

function isStandaloneMode(): boolean {
  try {
    return (
      sessionStorage.getItem("etp:kiosk") === "1"
      || window.matchMedia("(display-mode: standalone)").matches
      || window.matchMedia("(display-mode: minimal-ui)").matches
    );
  } catch {
    return false;
  }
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
  const [idleRotateAt, setIdleRotateAt] = useState<number | null>(null);
  const [nowTick, setNowTick] = useState(() => Math.floor(Date.now() / 1000));
  const [overview, setOverview] = useState<PrinterSyncResponse | null>(null);
  const [connectedSenders, setConnectedSenders] = useState(0);
  const [senderList, setSenderList] = useState<ConnectedSenderInfo[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [jobFilter, setJobFilter] = useState<PrinterJobFilter>("active");
  const [previewJob, setPreviewJob] = useState<Job | null>(null);
  const [currentJob, setCurrentJob] = useState<Job | null>(null);
  const [documentLoaded, setDocumentLoaded] = useState(false);
  const [autoPrint, setAutoPrint] = useState(() => readBoolPref("etp:auto_print", true));
  const [autoAdvance, setAutoAdvance] = useState(() => isStandaloneMode() && readBoolPref("etp:auto_advance", true));
  const [notifyOnConnect, setNotifyOnConnect] = useState(() => readBoolPref("etp:host_notify", true));
  const [printers, setPrinters] = useState<HostPrinterOption[]>(readStoredPrinters);
  const [printerDraft, setPrinterDraft] = useState("");
  const [bridgeActive, setBridgeActive] = useState(false);
  const [bridgeFeedback, setBridgeFeedback] = useState("");
  const [standalone] = useState(isStandaloneMode);
  const [busyConflict, setBusyConflict] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [toasts, setToasts] = useState<FloatingToast[]>([]);
  const [directOpen, setDirectOpen] = useState(false);
  const [directFile, setDirectFile] = useState<File | null>(null);
  const [directPrinterName, setDirectPrinterName] = useState("");
  const [directCopies, setDirectCopies] = useState("1");
  const [directPaperSize, setDirectPaperSize] = useState<PrintSettings["paperSize"]>("A4");
  const [directOrientation, setDirectOrientation] = useState<"PORTRAIT" | "LANDSCAPE">("PORTRAIT");
  const [directColorMode, setDirectColorMode] = useState<"MONO" | "COLOR">("COLOR");
  const [directDuplex, setDirectDuplex] = useState<PrintSettings["duplex"]>("one-sided");
  const [directSending, setDirectSending] = useState(false);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const pollLock = useRef(false);
  const pendingSync = useRef(false);
  const autoPrintedJobId = useRef<string | null>(null);
  const printingJobRef = useRef<Job | null>(null);
  const registration = useRef<Promise<{ data: { code: string; idleRotateAt?: number | null } } | null> | null>(null);
  const readyRef = useRef(false);
  const hostCodeRef = useRef("");
  const printersRef = useRef<HostPrinterOption[]>(printers);
  const bridgeActiveRef = useRef(false);
  const knownSendersRef = useRef<Set<string> | null>(null);
  const knownJobIdsRef = useRef<Set<string> | null>(null);
  const toastTimersRef = useRef<Map<string, number>>(new Map());
  const notifyOnConnectRef = useRef(notifyOnConnect);
  readyRef.current = ready;
  hostCodeRef.current = hostCode;
  printersRef.current = printers;
  bridgeActiveRef.current = bridgeActive;
  notifyOnConnectRef.current = notifyOnConnect;
  const tabChannelRef = useRef<BroadcastChannel | null>(null);

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushCornerToast = useCallback((notice: OutcomeNotice, dispatchOs = true) => {
    const existingTimer = toastTimersRef.current.get(notice.tag);
    if (existingTimer !== undefined) window.clearTimeout(existingTimer);
    setToasts((prev) => [
      ...prev.filter((item) => item.id !== notice.tag).slice(-3),
      { id: notice.tag, tone: notice.tone, title: notice.title, text: notice.text },
    ]);
    const timer = window.setTimeout(() => dismissToast(notice.tag), 6500);
    toastTimersRef.current.set(notice.tag, timer);
    if (dispatchOs) {
      sendDesktopNotification(notice, true);
      void sendLocalBridgeNotification(notice.title, notice.text);
    }
  }, [dismissToast]);

  useEffect(() => () => {
    for (const timer of toastTimersRef.current.values()) window.clearTimeout(timer);
    toastTimersRef.current.clear();
  }, []);

  const applySenderSnapshot = useCallback((nextSenders: ConnectedSenderInfo[]) => {
    setSenderList(nextSenders);
    const nextIds = new Set(nextSenders.map((item) => item.id));
    if (knownSendersRef.current === null) {
      knownSendersRef.current = nextIds;
      return;
    }
    const joined = nextSenders.filter((item) => !knownSendersRef.current!.has(item.id));
    knownSendersRef.current = nextIds;
    const notice = senderConnectNotice(joined);
    if (notice) {
      setMessage(notice.text);
      if (notifyOnConnectRef.current) {
        pushCornerToast(notice);
      }
    }
  }, [pushCornerToast]);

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
        const currentIds = new Set(data.jobs.map((job) => job.id));
        if (data.claimedJob?.id) currentIds.add(data.claimedJob.id);
        if (knownJobIdsRef.current === null) {
          knownJobIdsRef.current = currentIds;
        } else {
          const incoming = data.jobs.filter((job) => !TERMINAL_STATUSES.has(job.status) && !knownJobIdsRef.current!.has(job.id));
          for (const id of currentIds) knownJobIdsRef.current.add(id);
          const jobNotice = jobQueuedNotice(incoming);
          if (jobNotice) {
            setMessage(jobNotice.text);
            if (notifyOnConnectRef.current) {
              pushCornerToast(jobNotice);
            }
          }
        }
        if (typeof data.connectedSenders === "number") setConnectedSenders(data.connectedSenders);
        if (Array.isArray(data.senders)) applySenderSnapshot(data.senders);
        if (data.idleRotateAt !== undefined) setIdleRotateAt(data.idleRotateAt ?? null);
        if (Array.isArray(data.printers) && data.printers.length > 0 && printersRef.current.length === 0) {
          setPrinters(data.printers);
        }
        setLastSyncedAt(Math.floor(Date.now() / 1000));
        if (data.code) {
          if (hostCodeRef.current && hostCodeRef.current !== data.code) {
            setMessage("Chưa có máy con kết nối sau 10 phút — đã tự đổi sang mã mới để bảo mật.");
          }
          setHostCode(data.code);
        }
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
      if (isNetworkError(cause)) {
        setError(errorMessage(cause));
        return;
      }
      setReady(false);
      setBusyConflict((cause as { code?: string })?.code === "PRINTER_BUSY");
      setError(errorMessage(cause));
      await onRefreshDevice().catch(() => undefined);
    } finally {
      pollLock.current = false;
    }
  }, [onRefreshDevice, applySenderSnapshot, pushCornerToast]);

  const wsConnected = useHubSocket(
    ready ? `/api/ws?role=printer&session_id=${encodeURIComponent(printerSessionId)}` : null,
    useCallback((event) => {
      if (event.type === "job:queued" || event.type === "job:updated") {
        void syncQueue();
      } else if (event.type === "senders:count" && typeof event.count === "number") {
        setConnectedSenders(event.count);
        if (Array.isArray(event.senders)) applySenderSnapshot(event.senders);
        else if (event.count === 0) applySenderSnapshot([]);
        if (event.idleRotateAt !== undefined) {
          setIdleRotateAt(event.count > 0 ? null : event.idleRotateAt ?? null);
        }
      } else if (event.type === "host:code-rotated" && event.code) {
        setHostCode(event.code);
        setConnectedSenders(0);
        applySenderSnapshot([]);
        setIdleRotateAt(event.idleRotateAt ?? Math.floor(Date.now() / 1000) + 600);
        setMessage("Chưa có máy con kết nối sau 10 phút — đã tự đổi sang mã mới để bảo mật.");
        void syncQueue();
      } else if (event.type === "host:printers" && Array.isArray(event.printers)) {
        setPrinters(event.printers);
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
    }, [syncQueue, applySenderSnapshot]),
  );

  useEffect(() => {
    return subscribeSecondTick((now) => {
      setNowTick(now);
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
    });
  }, []);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("etp:printer-tab");
    tabChannelRef.current = channel;
    channel.onmessage = (event) => {
      const msg = event.data as { type?: string; from?: string } | null;
      if (!msg || msg.from === printerSessionId) return;
      if (msg.type === "who-is-printer" && readyRef.current) {
        channel.postMessage({ type: "printer-holder", from: printerSessionId });
      } else if (msg.type === "printer-claimed" && readyRef.current) {
        setReady(false);
        setBusyConflict(true);
        setError("Quyền máy chủ vừa được chuyển sang một tab khác.");
      }
    };
    return () => {
      tabChannelRef.current = null;
      channel.close();
    };
  }, []);

  useEffect(() => {
    const releaseOnLeave = () => {
      if (!readyRef.current || typeof navigator.sendBeacon !== "function") return;
      navigator.sendBeacon(
        "/api/printer/release",
        new Blob([JSON.stringify({ session_id: printerSessionId })], { type: "application/json" }),
      );
    };
    window.addEventListener("pagehide", releaseOnLeave);
    return () => window.removeEventListener("pagehide", releaseOnLeave);
  }, []);

  useEffect(() => {
    let active = true;
    let retryTimer: number | null = null;

    const attemptRegister = () => {
      if (!active) return;
      if (!registration.current) {
        registration.current = (async () => {
          if (typeof BroadcastChannel !== "undefined") {
            const hasPeer = await new Promise<boolean>((resolve) => {
              const probe = new BroadcastChannel("etp:printer-tab");
              let settled = false;
              const done = (result: boolean) => {
                if (settled) return;
                settled = true;
                window.clearTimeout(timer);
                probe.close();
                resolve(result);
              };
              const timer = window.setTimeout(() => done(false), 60);
              probe.onmessage = (event) => {
                const msg = event.data as { type?: string; from?: string } | null;
                if (msg?.type === "printer-holder" && msg.from !== printerSessionId) {
                  done(true);
                }
              };
              probe.postMessage({ type: "who-is-printer", from: printerSessionId });
            });
            if (hasPeer) return null;
          }
          return apiRequest<{ data: { code: string; idleRotateAt?: number | null } }>("/api/printer/register", {
            method: "POST",
            body: JSON.stringify({ session_id: printerSessionId, force: true }),
          });
        })();
      }
      void registration.current
        .then((res) => {
          if (!active) return;
          if (!res) {
            setBusyConflict(true);
            setError("Máy chủ này đang mở ở một tab khác.");
            return;
          }
          setHostCode(res.data.code);
          if (res.data.idleRotateAt !== undefined) setIdleRotateAt(res.data.idleRotateAt ?? null);
          setBusyConflict(false);
          setError("");
          setReady(true);
          tabChannelRef.current?.postMessage({ type: "printer-claimed", from: printerSessionId });
        })
        .catch((cause: { code?: string }) => {
          if (!active) return;
          registration.current = null;
          setBusyConflict(cause?.code === "PRINTER_BUSY");
          setError(errorMessage(cause));
          if (isNetworkError(cause)) {
            if (retryTimer !== null) window.clearTimeout(retryTimer);
            retryTimer = window.setTimeout(attemptRegister, 3000);
          }
        });
    };

    const onOnline = () => {
      if (!readyRef.current) attemptRegister();
      else void syncQueue();
    };
    window.addEventListener("online", onOnline);
    attemptRegister();
    return () => {
      active = false;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      window.removeEventListener("online", onOnline);
    };
  }, [syncQueue]);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(""), 4500);
    return () => window.clearTimeout(timer);
  }, [message]);

  useEffect(() => {
    if (!ready) return;
    void syncQueue();
    const intervalMs = wsConnected ? 25_000 : 1500;
    const poller = window.setInterval(() => void syncQueue(), intervalMs);
    const heartbeat = window.setInterval(() => {
      void apiRequest<{ data?: { code?: string } }>("/api/printer/heartbeat", { method: "POST" })
        .then((hb) => {
          setError("");
          if (hb.data?.code && hostCodeRef.current && hb.data.code !== hostCodeRef.current) {
            void syncQueue();
          }
        })
        .catch((cause) => {
          if (isNetworkError(cause)) {
            setError(errorMessage(cause));
            return;
          }
          setReady(false);
          setError(errorMessage(cause));
          void onRefreshDevice().catch(() => undefined);
        });
    }, 20_000);
    return () => { window.clearInterval(poller); window.clearInterval(heartbeat); };
  }, [ready, wsConnected, syncQueue, onRefreshDevice]);

  const markUncertainAfterPrint = useCallback(async (job: Job) => {
    try {
      await apiRequest(`/api/printer/jobs/${job.id}/status`, {
        method: "POST",
        body: JSON.stringify({ status: "UNCERTAIN" }),
      });
      printingJobRef.current = null;
      setCurrentJob(null);
      setDocumentLoaded(false);
      setMessage(`Đã đẩy lệnh "${job.fileName}" xuống máy in — chờ bạn kiểm tra bản giấy và xác nhận hoàn thành.`);
      await syncQueue();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, [syncQueue]);

  const printCurrentDocument = useCallback(async () => {
    if (!currentJob || (currentJob.status !== "CLAIMED" && currentJob.status !== "PRINTING") || !documentLoaded || !frameRef.current?.contentWindow) return;
    setPending(true);
    setError("");
    try {
      const requestedPrinter = currentJob.printSettings?.printerName;
      if (requestedPrinter && printersRef.current.length > 0) {
        if (!bridgeActiveRef.current) {
          if (standalone) {
            setError(`Khách chọn "${requestedPrinter}" nhưng chưa kết nối được cầu nối Windows. Hãy kiểm tra máy in rồi bấm Mở hộp thoại in.`);
            return;
          }
        } else {
          const switched = await selectLocalBridgePrinter(requestedPrinter);
          if (!switched) {
            setError(`Không thể tự chuyển máy in Windows sang "${requestedPrinter}". Vui lòng kiểm tra máy in rồi thử in lại.`);
            return;
          }
        }
      }

      let printingJob = currentJob;
      if (currentJob.status === "CLAIMED") {
        await apiRequest(`/api/printer/jobs/${currentJob.id}/status`, { method: "POST", body: JSON.stringify({ status: "PRINTING" }) });
        printingJob = { ...currentJob, status: "PRINTING" };
        setCurrentJob(printingJob);
      }
      printingJobRef.current = printingJob;

      const frameWin = frameRef.current.contentWindow;
      if (autoAdvance && standalone) {
        let handled = false;
        let focusTimer: number | null = null;
        let kioskFallbackTimer: number | null = null;
        const finish = () => {
          if (handled) return;
          handled = true;
          if (focusTimer !== null) window.clearTimeout(focusTimer);
          if (kioskFallbackTimer !== null) window.clearTimeout(kioskFallbackTimer);
          frameWin.removeEventListener("afterprint", finish);
          window.removeEventListener("afterprint", finish);
          window.removeEventListener("focus", onWindowFocus);
          if (printingJobRef.current?.id === printingJob.id) {
            void markUncertainAfterPrint(printingJob);
          }
        };
        const onWindowFocus = () => {
          if (handled) return;
          finish();
        };
        frameWin.addEventListener("afterprint", finish);
        window.addEventListener("afterprint", finish);
        focusTimer = window.setTimeout(() => {
          if (!handled) window.addEventListener("focus", onWindowFocus);
        }, 500);
        kioskFallbackTimer = window.setTimeout(finish, 2500);
      }

      frameWin.focus();
      frameWin.print();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }, [currentJob, documentLoaded, autoAdvance, standalone, markUncertainAfterPrint]);

  useEffect(() => {
    if (!autoPrint || pending || !currentJob || currentJob.status !== "CLAIMED" || !documentLoaded) return;
    if (!isBrowserPrintable(currentJob.contentType)) return;
    if (autoPrintedJobId.current === currentJob.id) return;
    if (hasCustomDriverOptions(currentJob)) {
      autoPrintedJobId.current = currentJob.id;
      setMessage(`Lệnh "${currentJob.fileName}" có tùy chỉnh in riêng (${formatPrintSummary(currentJob)}). Vui lòng chỉnh đúng trong hộp thoại In rồi bấm Mở hộp thoại in.`);
      return;
    }
    const jobId = currentJob.id;
    const timer = window.setTimeout(() => {
      autoPrintedJobId.current = jobId;
      void printCurrentDocument();
    }, 200);
    return () => window.clearTimeout(timer);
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

  async function toggleConnectNotify() {
    setError("");
    if (notifyOnConnect && (!supportsBrowserNotifications() || Notification.permission !== "default")) {
      setNotifyOnConnect(false);
      try { localStorage.setItem("etp:host_notify", "0"); } catch { /* Optional storage. */ }
      setMessage("Đã tắt thông báo desktop khi có máy con kết nối.");
      return;
    }
    const perm = await ensureNotificationPermission();
    setNotifyOnConnect(true);
    try { localStorage.setItem("etp:host_notify", "1"); } catch { /* Optional storage. */ }
    if (perm === "denied") {
      setError("Trình duyệt đang chặn thông báo desktop. Hệ thống vẫn hiện thông báo góc màn hình trong trang.");
      pushCornerToast({
        tone: "warning",
        title: "Thông báo góc màn hình đã bật",
        text: "Sẽ hiện thông báo nổi tại góc màn hình khi máy con kết nối hoặc gửi tài liệu.",
        tag: "etp-notify-enabled",
      }, false);
    } else if (perm === "granted") {
      const text = "Đã bật thông báo Windows & góc màn hình khi máy con kết nối hoặc gửi tài liệu.";
      setMessage(text);
      pushCornerToast({
        tone: "success",
        title: "Thông báo máy chủ đã bật",
        text,
        tag: "etp-notify-enabled",
      });
    } else {
      const text = "Đã bật thông báo góc màn hình khi máy con kết nối hoặc gửi tài liệu.";
      setMessage(text);
      pushCornerToast({
        tone: "success",
        title: "Thông báo máy chủ đã bật",
        text,
        tag: "etp-notify-enabled",
      }, false);
    }
  }

  const pushHostPrinters = useCallback(async (nextList: HostPrinterOption[]) => {
    setPrinters(nextList);
    try { localStorage.setItem("etp:host_printers", JSON.stringify(nextList)); } catch { /* Optional storage. */ }
    if (!readyRef.current) return;
    await apiRequest<{ data: { printers: HostPrinterOption[] } }>("/api/printer/printers", {
      method: "POST",
      body: JSON.stringify({ printers: nextList }),
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!ready) return;
    let active = true;
    let retryTimer: number | null = null;
    const syncPrintersFromLocal = async (allowRetry: boolean) => {
      const found = await fetchLocalBridgePrinters();
      if (!active) return;
      if (found !== null) {
        setBridgeActive(true);
        if (found.length > 0) {
          void pushHostPrinters(found);
          return;
        }
      } else {
        setBridgeActive(false);
        if (allowRetry) {
          retryTimer = window.setTimeout(() => void syncPrintersFromLocal(false), 2500);
        }
      }
      if (printersRef.current.length > 0) {
        void pushHostPrinters(printersRef.current);
      }
    };
    void syncPrintersFromLocal(true);
    return () => {
      active = false;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
    };
  }, [ready, pushHostPrinters]);

  useEffect(() => {
    if (printers.length === 0) {
      setDirectPrinterName("");
      return;
    }
    if (!directPrinterName || !printers.some((item) => item.name === directPrinterName)) {
      setDirectPrinterName(printers.find((item) => item.isDefault)?.name ?? printers[0].name);
    }
  }, [printers, directPrinterName]);

  async function scanWindowsPrinters() {
    setError("");
    setBridgeFeedback("Đang quét máy in từ Windows…");
    const found = await fetchLocalBridgePrinters();
    if (found === null) {
      setBridgeActive(false);
      const notice = "Không kết nối được cầu nối Windows (127.0.0.1:47123). Hãy tải lại và mở bằng file .bat mới, hoặc thêm tên máy in thủ công bên trên.";
      setBridgeFeedback(notice);
      setMessage(notice);
      return;
    }
    setBridgeActive(true);
    await pushHostPrinters(found);
    const notice = found.length > 0
      ? `Đã quét và chia sẻ ${found.length} máy in từ Windows cho khách chọn.`
      : "Đã kết nối cầu nối nhưng Windows chưa có máy in vật lý nào (Epson, Canon…). Bạn có thể thêm tay tên máy in bên trên.";
    setBridgeFeedback(notice);
    setMessage(notice);
  }

  async function addManualPrinter(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const clean = printerDraft.trim();
    if (!clean) return;
    if (printers.some((item) => item.name.toLowerCase() === clean.toLowerCase())) {
      setError("Máy in này đã có trong danh sách.");
      return;
    }
    setError("");
    const next = [...printers, { name: clean, isDefault: printers.length === 0, status: "Sẵn sàng" }];
    setPrinterDraft("");
    await pushHostPrinters(next);
    setMessage(`Đã thêm "${clean}" vào danh sách máy in cho khách chọn.`);
  }

  async function setDefaultPrinterOption(name: string) {
    const next = printers.map((item) => ({ ...item, isDefault: item.name === name }));
    if (bridgeActive) await selectLocalBridgePrinter(name);
    await pushHostPrinters(next);
    setMessage(`Đã đặt "${name}" làm máy in mặc định.`);
  }

  async function removePrinterOption(name: string) {
    const remaining = printers.filter((item) => item.name !== name);
    if (remaining.length > 0 && !remaining.some((item) => item.isDefault)) {
      remaining[0] = { ...remaining[0], isDefault: true };
    }
    await pushHostPrinters(remaining);
  }

  function downloadKioskLauncher() {
    const allowedOrigin = window.location.origin;
    const baseUrl = `${allowedOrigin}/in?kiosk=1`;
    const psInit = [
      "$prefBase = Join-Path $env:LocalAppData 'NHN-Print-Kiosk'",
      "$prefDir = Join-Path $prefBase 'Default'",
      "New-Item -ItemType Directory -Force -Path $prefDir | Out-Null",
      "try { Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 47123 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { if ($_.OwningProcess -and $_.OwningProcess -ne $PID) { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue } } } catch {}",
      "$token = [Guid]::NewGuid().ToString('N')",
      "[System.IO.File]::WriteAllText((Join-Path $prefBase 'bridge.token'), $token, [System.Text.Encoding]::ASCII)",
      "$prefFile = Join-Path $prefDir 'Preferences'",
      "$prefs = if (Test-Path $prefFile) { try { Get-Content $prefFile -Raw | ConvertFrom-Json } catch { [pscustomobject]@{} } } else { [pscustomobject]@{} }",
      "if (-not $prefs.profile) { $prefs | Add-Member -NotePropertyName profile -NotePropertyValue ([pscustomobject]@{}) -Force }",
      "if (-not $prefs.profile.content_settings) { $prefs.profile | Add-Member -NotePropertyName content_settings -NotePropertyValue ([pscustomobject]@{}) -Force }",
      "if (-not $prefs.profile.content_settings.exceptions) { $prefs.profile.content_settings | Add-Member -NotePropertyName exceptions -NotePropertyValue ([pscustomobject]@{}) -Force }",
      "if (-not $prefs.profile.content_settings.exceptions.notifications) { $prefs.profile.content_settings.exceptions | Add-Member -NotePropertyName notifications -NotePropertyValue ([pscustomobject]@{}) -Force }",
      `$prefs.profile.content_settings.exceptions.notifications | Add-Member -NotePropertyName '${allowedOrigin.replace(/'/g, "''")},*' -NotePropertyValue ([pscustomobject]@{ setting = 1 }) -Force`,
      "$raw = @(Get-CimInstance Win32_Printer | Where-Object { $_.Name -notmatch 'Microsoft Print to PDF|Microsoft XPS|OneNote|Fax|Adobe PDF|Foxit|Send To OneNote' })",
      "$list = @($raw | ForEach-Object { @{ name = [string]$_.Name; isDefault = [bool]$_.Default; status = if ($_.WorkOffline) { 'Ngoại tuyến' } else { 'Sẵn sàng' } } })",
      "$json = (@{ printers = $list } | ConvertTo-Json -Compress -Depth 4)",
      "$b64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json)).Replace('+', '-').Replace('/', '_').TrimEnd('=')",
      "[System.IO.File]::WriteAllText((Join-Path $prefBase 'printers.b64'), $b64, [System.Text.Encoding]::ASCII)",
      "if ($raw.Count -gt 0) {",
      "  $pick = ($raw | Where-Object { $_.Name -match 'EPSON' } | Select-Object -First 1)",
      "  if (-not $pick) { $pick = ($raw | Where-Object { $_.Default } | Select-Object -First 1) }",
      "  if (-not $pick) { $pick = $raw[0] }",
      "  if (-not $pick.Default) { try { (New-Object -ComObject WScript.Network).SetDefaultPrinter($pick.Name) } catch {} }",
      "  $sticky = (@{ version = 2; recentDestinations = @(); isHeaderFooterEnabled = $false; isCssBackgroundEnabled = $true } | ConvertTo-Json -Compress -Depth 6)",
      "  if (-not $prefs.printing) { $prefs | Add-Member -NotePropertyName printing -NotePropertyValue ([pscustomobject]@{}) -Force }",
      "  $prefs.printing | Add-Member -NotePropertyName print_preview_sticky_settings -NotePropertyValue ([pscustomobject]@{ appState = $sticky }) -Force",
      "  Write-Host ('May in mac dinh: ' + $pick.Name)",
      "} else { Write-Host 'Chua tim thay may in vat ly tren Windows.' }",
      "[System.IO.File]::WriteAllText($prefFile, ($prefs | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))",
    ].join("\r\n");
    const psBridge = [
      `$allowedOrigin = '${allowedOrigin.replace(/'/g, "''")}'`,
      "$bridgeToken = [string]$env:ETP_BRIDGE_TOKEN",
      "if (-not $bridgeToken) { exit 0 }",
      "$listener = [System.Net.HttpListener]::new()",
      "$listener.Prefixes.Add('http://127.0.0.1:47123/')",
      "try { $listener.Start() } catch { exit 0 }",
      "function Add-Cors($res) {",
      "  $res.Headers['Access-Control-Allow-Origin'] = $allowedOrigin",
      "  $res.Headers['Vary'] = 'Origin'",
      "  $res.Headers['Access-Control-Allow-Private-Network'] = 'true'",
      "  $res.Headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS'",
      "  $res.Headers['Access-Control-Allow-Headers'] = 'Content-Type, X-Bridge-Token, Access-Control-Request-Private-Network'",
      "}",
      "function Send-Json($res, $code, $obj) {",
      "  Add-Cors $res",
      "  $res.StatusCode = $code",
      "  $res.ContentType = 'application/json; charset=utf-8'",
      "  $bytes = [System.Text.Encoding]::UTF8.GetBytes(($obj | ConvertTo-Json -Compress -Depth 5))",
      "  $res.ContentLength64 = $bytes.Length",
      "  $res.OutputStream.Write($bytes, 0, $bytes.Length)",
      "  $res.Close()",
      "}",
      "$idleDeadline = [DateTime]::UtcNow.AddHours(12)",
      "while ($listener.IsListening -and [DateTime]::UtcNow -lt $idleDeadline) {",
      "  $ctx = $listener.GetContext()",
      "  $req = $ctx.Request",
      "  $res = $ctx.Response",
      "  try {",
      "    $origin = [string]$req.Headers['Origin']",
      "    if ($origin -ne $allowedOrigin) { $res.StatusCode = 403; $res.ContentLength64 = 0; $res.Close(); continue }",
      "    if ($req.HttpMethod -eq 'OPTIONS') { Add-Cors $res; $res.StatusCode = 200; $res.ContentLength64 = 0; $res.Close(); continue }",
      "    $idleDeadline = [DateTime]::UtcNow.AddHours(12)",
      "    if ([string]$req.Headers['X-Bridge-Token'] -ne $bridgeToken) { Send-Json $res 401 @{ error = 'unauthorized' }; continue }",
      "    if ($req.Url.AbsolutePath -eq '/printers') {",
      "      $raw = @(Get-CimInstance Win32_Printer | Where-Object { $_.Name -notmatch 'Microsoft Print to PDF|Microsoft XPS|OneNote|Fax|Adobe PDF|Foxit|Send To OneNote' })",
      "      $list = @($raw | ForEach-Object { @{ name = [string]$_.Name; isDefault = [bool]$_.Default; status = if ($_.WorkOffline) { 'Ngoại tuyến' } else { 'Sẵn sàng' } } })",
      "      Send-Json $res 200 @{ printers = $list }",
      "      continue",
      "    }",
      "    if ($req.HttpMethod -eq 'POST' -and $req.Url.AbsolutePath -eq '/select-printer') {",
      "      $reader = [System.IO.StreamReader]::new($req.InputStream, [System.Text.Encoding]::UTF8)",
      "      $bodyText = $reader.ReadToEnd(); $reader.Close()",
      "      $name = ''",
      "      try { $name = [string](($bodyText | ConvertFrom-Json).name) } catch {}",
      "      $ok = $false",
      "      if ($name) {",
      "        $match = Get-CimInstance Win32_Printer | Where-Object { $_.Name -eq $name } | Select-Object -First 1",
      "        if ($match) { try { (New-Object -ComObject WScript.Network).SetDefaultPrinter($match.Name); $ok = $true } catch {} }",
      "      }",
      "      if ($ok) { Send-Json $res 200 @{ ok = $true } } else { Send-Json $res 422 @{ ok = $false; error = 'printer_not_found' } }",
      "      continue",
      "    }",
      "    if ($req.HttpMethod -eq 'POST' -and $req.Url.AbsolutePath -eq '/notify') {",
      "      $reader = [System.IO.StreamReader]::new($req.InputStream, [System.Text.Encoding]::UTF8)",
      "      $bodyText = $reader.ReadToEnd(); $reader.Close()",
      "      $title = 'Epson Temp Print'; $text = ''",
      "      try { $p = $bodyText | ConvertFrom-Json; if ($p.title) { $title = [string]$p.title }; if ($p.text) { $text = [string]$p.text } } catch {}",
      "      $ok = $false",
      "      try {",
      "        [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
      "        [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null",
      "        $t = [System.Security.SecurityElement]::Escape($title)",
      "        $b = [System.Security.SecurityElement]::Escape($text)",
      "        $xml = [Windows.Data.Xml.Dom.XmlDocument]::new()",
      '        $xml.LoadXml("<toast><visual><binding template=\'ToastText02\'><text id=\'1\'>$t</text><text id=\'2\'>$b</text></binding></visual></toast>")',
      "        $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)",
      "        [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show($toast)",
      "        $ok = $true",
      "      } catch {}",
      "      Send-Json $res 200 @{ ok = $ok }",
      "      continue",
      "    }",
      "    Send-Json $res 404 @{ error = 'not_found' }",
      "  } catch { try { Send-Json $res 500 @{ error = 'bridge_error' } } catch {} }",
      "}",
    ].join("\r\n");
    const encodedInit = encodePowerShellBase64(psInit);
    const encodedBridge = encodePowerShellBase64(psBridge);
    const script = [
      "@echo off",
      "setlocal",
      'set "PC_NAME=%COMPUTERNAME%"',
      'set "PROFILE_DIR=%LocalAppData%\\NHN-Print-Kiosk"',
      `powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encodedInit}`,
      'set "PRINTERS_B64="',
      'if exist "%PROFILE_DIR%\\printers.b64" set /p PRINTERS_B64=<"%PROFILE_DIR%\\printers.b64"',
      'set "ETP_BRIDGE_TOKEN="',
      'if exist "%PROFILE_DIR%\\bridge.token" (',
      '  set /p ETP_BRIDGE_TOKEN=<"%PROFILE_DIR%\\bridge.token"',
      '  del /f /q "%PROFILE_DIR%\\bridge.token" >nul 2>&1',
      ")",
      `start "" /min powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand ${encodedBridge}`,
      `set "TARGET_URL=${baseUrl}&pc=%PC_NAME: =+%&printers=%PRINTERS_B64%&bridgeToken=%ETP_BRIDGE_TOKEN%"`,
      'if exist "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" (',
      '  start "" "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" --kiosk-printing --no-first-run --no-default-browser-check "--user-data-dir=%PROFILE_DIR%" "--app=%TARGET_URL%"',
      "  exit /b",
      ")",
      'if exist "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe" (',
      '  start "" "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe" --kiosk-printing --no-first-run --no-default-browser-check "--user-data-dir=%PROFILE_DIR%" "--app=%TARGET_URL%"',
      "  exit /b",
      ")",
      'if exist "%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe" (',
      '  start "" "%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe" --kiosk-printing --no-first-run --no-default-browser-check "--user-data-dir=%PROFILE_DIR%" "--app=%TARGET_URL%"',
      "  exit /b",
      ")",
      'if exist "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" (',
      '  start "" "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" --kiosk-printing --no-first-run --no-default-browser-check "--user-data-dir=%PROFILE_DIR%" "--app=%TARGET_URL%"',
      "  exit /b",
      ")",
      'if exist "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" (',
      '  start "" "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" --kiosk-printing --no-first-run --no-default-browser-check "--user-data-dir=%PROFILE_DIR%" "--app=%TARGET_URL%"',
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
    setMessage("Đã tải epson-auto-print.bat bản bảo mật mới (chỉ cho phép website này kết nối cầu nối máy in).");
  }

  async function activate(force = false) {
    setPending(true);
    setError("");
    try {
      const res = await apiRequest<{ data: { code: string; idleRotateAt?: number | null } }>("/api/printer/register", {
        method: "POST",
        body: JSON.stringify({ session_id: printerSessionId, ...(force ? { force: true } : {}) }),
      });
      setHostCode(res.data.code);
      if (res.data.idleRotateAt !== undefined) setIdleRotateAt(res.data.idleRotateAt ?? null);
      setBusyConflict(false);
      setReady(true);
      tabChannelRef.current?.postMessage({ type: "printer-claimed", from: printerSessionId });
    } catch (cause) {
      setBusyConflict((cause as { code?: string })?.code === "PRINTER_BUSY");
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  async function handleChangeRole() {
    if (readyRef.current) {
      readyRef.current = false;
      await apiRequest("/api/printer/release", { method: "POST" }).catch(() => undefined);
    }
    onChangeDevice();
  }

  async function rotateCode() {
    setPending(true);
    setError("");
    setMessage("");
    try {
      const res = await apiRequest<{ data: { code: string; idleRotateAt?: number | null } }>("/api/printer/rotate-code", { method: "POST" });
      setHostCode(res.data.code);
      setConnectedSenders(0);
      setIdleRotateAt(res.data.idleRotateAt ?? Math.floor(Date.now() / 1000) + 600);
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

  async function submitDirectPrint(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (directSending || !hostCode || !directFile) return;
    setDirectSending(true);
    setError("");
    setMessage("");
    try {
      if (directFile.size > 20 * 1024 * 1024) throw new Error("Tệp vượt quá giới hạn 20 MB.");
      const base64 = await fileToBase64(directFile);
      const printSettings: PrintSettings = {
        ...(directPrinterName ? { printerName: directPrinterName } : {}),
        paperSize: directPaperSize,
        pageRange: "all",
        pageRangeText: "",
        pagesPerSheet: 1,
        margin: "default",
        marginMm: 10,
        scaleMode: "default",
        scalePercent: 100,
        duplex: directDuplex,
      };
      const created = await apiRequest<{ data: { job: { id: string } } }>("/api/jobs", {
        method: "POST",
        headers: { "Idempotency-Key": randomId() },
        body: JSON.stringify({
          hostCode,
          fileName: directFile.name,
          fileBase64: base64,
          copies: directCopies,
          paperSize: directPaperSize,
          orientation: directOrientation,
          colorMode: directColorMode,
          printSettings,
        }),
      });
      if (created?.data?.job?.id) knownJobIdsRef.current?.add(created.data.job.id);
      setDirectFile(null);
      setDirectOpen(false);
      setMessage(`Đã đưa "${directFile.name}" vào hàng in trên máy chủ.`);
      await syncQueue();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setDirectSending(false);
    }
  }

  const allJobs = overview?.jobs ?? [];
  const activeJobs = allJobs.filter((job) => !TERMINAL_STATUSES.has(job.status));
  const listedJobs = jobFilter === "active" ? activeJobs : allJobs;
  const formattedCode = hostCode ? `${hostCode.slice(0, 3)} ${hostCode.slice(3)}` : "------";
  const senderLink = hostCode ? `${window.location.origin}/gui?host=${hostCode}` : "";

  return (
    <main className="single-page">
      <header className="role-topbar">
        <div className="role-topbar-title">
          <div className="brand-logo-badge">
            <img src="/nhn-logo.png" alt="NHN Software Engineer" width={72} height={50} />
          </div>
          <div>
            <p className="eyebrow">NHN · Epson Temp Print · Máy chủ</p>
            <h1>Máy chủ nhận lệnh in</h1>
            <div className="topbar-meta"><DeviceNameBadge hostName={hostName} suffix={printers.find((p) => p.isDefault)?.name ? ` · ${printers.find((p) => p.isDefault)?.name}` : ""} onUpdated={onRefreshDevice} /></div>
          </div>
        </div>
        <div className="role-topbar-actions">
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
            {ready ? "Đang hoạt động" : "Chưa hoạt động"}
          </span>
          <button type="button" className="button button-small button-subtle" onClick={() => void handleChangeRole()}>Đổi vai trò</button>
        </div>
      </header>

      {error && (
        <div className="notice notice-error" role="alert">
          <span>{error}</span>
          {!ready && !busyConflict && (
            <button type="button" className="button button-small button-outline" disabled={pending} onClick={() => void activate(true)}>
              Thử kết nối lại
            </button>
          )}
        </div>
      )}
      {message && <p className="notice notice-success" role="status">{message}</p>}

      {ready && hostCode && (
        <section className="panel host-code-banner" aria-label="Mã kết nối máy chủ">
          <div className="host-code-main">
            <div className="host-code-heading">
              <span className="eyebrow">Mã máy chủ cho máy con nhập</span>
              <span className="host-spec-tag">1 máy chủ · 9 máy con · Tự xóa 5 phút</span>
            </div>
            <strong className="host-code-value" aria-label={`Mã máy chủ ${hostCode}`}>{formattedCode}</strong>
            <p className="host-idle-hint">
              {connectedSenders > 0
                ? `Đang có ${connectedSenders} máy con kết nối · Giữ nguyên mã hiện tại.`
                : idleRotateAt !== null && idleRotateAt > nowTick
                  ? `Chưa có máy con kết nối · Tự đổi mã sau ${remainingLabel(idleRotateAt)}.`
                  : "Chưa có máy con kết nối · Tự đổi mã sau 10 phút chờ trống."}
            </p>
          </div>
          <div className="host-code-actions">
            <button type="button" className={`button button-small ${directOpen ? "button-primary" : "button-outline"}`} onClick={() => setDirectOpen((prev) => !prev)}>
              {directOpen ? "Đóng in tại máy" : "+ In tại máy này"}
            </button>
            <button type="button" className="button button-small button-primary" disabled={pending} onClick={() => void copyValue(hostCode, "Đã sao chép mã máy chủ.")}>Sao chép mã</button>
            <button type="button" className="button button-small button-outline" disabled={pending} onClick={() => void copyValue(senderLink, "Đã sao chép liên kết cho máy con.")}>Link máy con</button>
            <button type="button" className="button button-small button-subtle" disabled={pending} onClick={() => void rotateCode()}>Đổi mã</button>
          </div>
        </section>
      )}

      {ready && hostCode && directOpen && (
        <form className="panel direct-print-panel" onSubmit={(e) => void submitDirectPrint(e)}>
          <div className="panel-heading">
            <div>
              <h2>In trực tiếp trên máy chủ</h2>
              <p className="direct-print-sub">Chọn bất kỳ tệp nào trên máy này để đưa thẳng vào hàng đợi in.</p>
            </div>
            <button type="button" className="button button-small button-subtle" disabled={directSending} onClick={() => setDirectOpen(false)}>Đóng</button>
          </div>
          <div className="direct-print-grid">
            <FileDrop file={directFile} onFileChange={setDirectFile} />
            <div className="direct-print-options">
              {printers.length > 0 && (
                <div className="ctrlp-row">
                  <label htmlFor="direct-printer">Máy in</label>
                  <select id="direct-printer" value={directPrinterName} onChange={(e) => setDirectPrinterName(e.currentTarget.value)}>
                    {printers.map((item) => (
                      <option key={item.name} value={item.name}>
                        {item.name}{item.isDefault ? " (Mặc định)" : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="ctrlp-row">
                <label htmlFor="direct-copies">Số bản</label>
                <input id="direct-copies" type="number" min="1" max="99" required value={directCopies} onChange={(e) => setDirectCopies(e.currentTarget.value)} />
              </div>
              <div className="ctrlp-row">
                <label htmlFor="direct-paper">Khổ giấy</label>
                <select id="direct-paper" value={directPaperSize} onChange={(e) => setDirectPaperSize(e.currentTarget.value as PrintSettings["paperSize"])}>
                  <option value="A4">A4</option>
                  <option value="A3">A3</option>
                  <option value="A5">A5</option>
                  <option value="Letter">Letter</option>
                  <option value="Legal">Legal</option>
                </select>
              </div>
              <div className="ctrlp-row">
                <label htmlFor="direct-orientation">Bố cục</label>
                <select id="direct-orientation" value={directOrientation} onChange={(e) => setDirectOrientation(e.currentTarget.value as "PORTRAIT" | "LANDSCAPE")}>
                  <option value="PORTRAIT">Khổ dọc</option>
                  <option value="LANDSCAPE">Khổ ngang</option>
                </select>
              </div>
              <div className="ctrlp-row">
                <label htmlFor="direct-color">Màu</label>
                <select id="direct-color" value={directColorMode} onChange={(e) => setDirectColorMode(e.currentTarget.value as "MONO" | "COLOR")}>
                  <option value="COLOR">Màu</option>
                  <option value="MONO">Đen trắng</option>
                </select>
              </div>
              <div className="ctrlp-row">
                <label htmlFor="direct-duplex">Hai mặt</label>
                <select id="direct-duplex" value={directDuplex} onChange={(e) => setDirectDuplex(e.currentTarget.value as PrintSettings["duplex"])}>
                  <option value="one-sided">Một mặt</option>
                  <option value="long-edge">Lật cạnh dài</option>
                  <option value="short-edge">Lật cạnh ngắn</option>
                </select>
              </div>
              <div className="ctrlp-footer-actions">
                <button type="submit" className="button button-primary" disabled={directSending || !directFile}>
                  {directSending ? "Đang gửi…" : "Gửi & In ngay"}
                </button>
                <button type="button" className="button button-outline" disabled={directSending || !directFile} onClick={() => setDirectFile(null)}>
                  Xóa tệp
                </button>
              </div>
            </div>
          </div>
        </form>
      )}

      {!ready && (
        <section className="panel printer-activate">
          <h2>Kết nối máy chủ</h2>
          <p>{busyConflict
            ? "Có thể tab trước vừa đóng hoặc trình duyệt vừa tải lại. Nếu chỉ có tab này đang mở, bấm nút bên dưới để nhận lại quyền ngay."
            : "Giữ cửa sổ này mở để nhận lệnh in từ máy con. Chỉ một tab trên máy tính này được giữ khóa."}</p>
          {busyConflict && (
            <button type="button" className="button button-primary" disabled={pending} onClick={() => void activate(true)}>
              {pending ? "Đang kết nối…" : "Nhận lại quyền máy chủ ngay"}
            </button>
          )}
          <button type="button" className={`button ${busyConflict ? "button-outline" : "button-primary"}`} disabled={pending} onClick={() => void activate(false)}>
            {pending ? "Đang kết nối…" : "Thử lại kết nối"}
          </button>
          <button type="button" className="button button-subtle" onClick={() => void handleChangeRole()}>Đổi vai trò</button>
        </section>
      )}

      {ready && (
        <div className="printer-grid">
          <section className="panel current-print-panel" aria-labelledby="current-print-heading">
            <div className="panel-heading">
              <div><p className="eyebrow">ĐANG IN</p><h2 id="current-print-heading">{currentJob?.fileName ?? "Không có lệnh đang in"}</h2></div>
              <div className="printer-heading-right">
                {standalone && (
                  <label className="auto-print-toggle">
                    <input type="checkbox" checked={autoAdvance} onChange={(e) => toggleAutoAdvance(e.currentTarget.checked)} />
                    <span>Tự chuyển sang chờ xác nhận giấy</span>
                  </label>
                )}
                {currentJob && <StatusBadge status={currentJob.status} />}
              </div>
            </div>
            {currentJob ? (
              (() => {
                const printable = isBrowserPrintable(currentJob.contentType);
                const jobFileUrl = `/api/printer/jobs/${currentJob.id}/file?session_id=${printerSessionId}`;
                const downloadUrl = `${jobFileUrl}&download=1`;
                const ext = (currentJob.fileName.split(".").pop() ?? "FILE").toUpperCase().slice(0, 8);
                return (
                  <>
                    <p className="current-print-meta">{formatPrintSummary(currentJob)} · gửi từ {currentJob.hostName}</p>
                    {currentJob.printSettings?.printerName && (
                      <p className="print-target-badge">
                        Máy in khách chọn: <strong>{currentJob.printSettings.printerName}</strong>
                      </p>
                    )}
                    <div className={`document-frame-wrap${currentJob.colorMode === "MONO" ? " is-mono" : ""}`}>
                      {printable ? (
                        <>
                          <iframe
                            ref={frameRef}
                            key={currentJob.id}
                            className="document-frame"
                            src={jobFileUrl}
                            title={`Xem trước ${currentJob.fileName}`}
                            onLoad={() => setDocumentLoaded(true)}
                          />
                          {!documentLoaded && <p className="frame-loading" role="status">Đang tải tài liệu…</p>}
                        </>
                      ) : (
                        <div className="file-sheet-preview">
                          <span className="file-ext-pill">{ext}</span>
                          <strong>{currentJob.fileName}</strong>
                          <p>Tệp này cần tải về máy chủ để mở bằng phần mềm tương ứng (Word, Excel, …) rồi in.</p>
                          <a className="button button-primary" href={downloadUrl} download={currentJob.fileName}>
                            Tải tệp xuống để in
                          </a>
                        </div>
                      )}
                    </div>
                    <div className="print-actions">
                      {printable ? (
                        <button type="button" className="button button-primary" disabled={!documentLoaded || pending || (currentJob.status !== "CLAIMED" && currentJob.status !== "PRINTING")} onClick={() => void printCurrentDocument()}>Mở hộp thoại in</button>
                      ) : (
                        <a className="button button-primary" href={downloadUrl} download={currentJob.fileName}>Tải tệp xuống</a>
                      )}
                      <button type="button" className="button button-subtle" disabled={pending || currentJob.status !== "PRINTING"} onClick={() => void updateStatus("UNCERTAIN")}>Không chắc kết quả</button>
                      <button type="button" className="button button-danger" disabled={pending} onClick={() => void updateStatus("FAILED")}>Đánh dấu không in được</button>
                      <button type="button" className="button button-outline" disabled={pending || (printable && currentJob.status !== "PRINTING")} onClick={() => void updateStatus("COMPLETED")}>Xác nhận đã in xong</button>
                    </div>
                    <p className="form-footnote">
                      {!printable
                        ? "Sau khi tải tệp về và in xong trên máy tính, bấm Xác nhận đã in xong để xóa tệp và chuyển lệnh kế tiếp."
                        : standalone
                          ? "Chế độ App/Kiosk chỉ tự đẩy tài liệu xuống máy in rồi chuyển sang 'Chưa xác nhận' — tệp chỉ bị xóa sau khi bạn kiểm tra bản giấy và bấm Xác nhận đã in xong."
                          : "Tab thường luôn hiện hộp thoại xác nhận In của trình duyệt. Kiểm tra bản giấy thực tế rồi mới bấm Xác nhận đã in xong."}
                    </p>
                  </>
                );
              })()
            ) : <p className="empty-state">Đang chờ máy con nhập mã {formattedCode} và gửi tài liệu.</p>}
          </section>

          <div className="printer-side-column">
            <section className="panel printer-stats" aria-label="Thống kê máy chủ">
              <div className="stat-item"><span>Đang chờ</span><strong>{overview?.queued ?? 0}</strong></div>
              <div className="stat-item"><span>Hoàn thành hôm nay</span><strong>{overview?.completedToday ?? 0}</strong></div>
              <div className="stat-item"><span>Cần kiểm tra</span><strong className={overview?.attention ? "stat-warning" : ""}>{overview?.attention ?? 0}</strong></div>
              <div className="stat-item"><span>Thiết bị đã kết nối</span><strong>{connectedSenders} / 9</strong></div>
            </section>

            <section className="panel connected-senders-panel" aria-labelledby="connected-senders-heading">
              <div className="panel-heading panel-heading-wrap">
                <h2 id="connected-senders-heading">Máy con đang kết nối ({connectedSenders} / 9)</h2>
                <div className="printer-heading-right">
                  <button
                    type="button"
                    className={`button button-small auto-mode-btn${notifyOnConnect ? " is-on" : ""}`}
                    aria-pressed={notifyOnConnect}
                    title="Hiện thông báo góc màn hình Windows khi máy con kết nối hoặc gửi tài liệu"
                    onClick={() => void toggleConnectNotify()}
                  >
                    <span className="connection-dot" aria-hidden="true" />
                    {notifyOnConnect ? "Thông báo: BẬT" : "Thông báo: TẮT"}
                  </button>
                  <span className="ctrlp-summary-tag">{connectedSenders > 0 ? "Đang trực tuyến" : "Trống"}</span>
                </div>
              </div>
              {senderList.length > 0 ? (
                <ul className="connected-sender-grid" aria-label="Danh sách máy con đang kết nối">
                  {senderList.map((sender) => (
                    <li key={sender.id} className="connected-sender-chip">
                      <span className="connection-dot" aria-hidden="true" />
                      <div className="connected-sender-info">
                        <strong>{sender.label}</strong>
                        <span>{formatSenderDeviceMeta(sender)} · từ {formatTime(sender.connectedAt)}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="connected-senders-empty">
                  {connectedSenders > 0
                    ? `Đang có ${connectedSenders} máy con kết nối (đang đồng bộ tên thiết bị…).`
                    : "Chưa có máy con nào mở trang gửi."}
                </p>
              )}
            </section>

            <section className="panel printer-log" aria-labelledby="printer-jobs-heading">
              <div className="panel-heading panel-heading-wrap">
                <h2 id="printer-jobs-heading">Hàng đợi & nhật ký ({allJobs.length})</h2>
                <div className="filter-tabs" role="tablist" aria-label="Lọc lệnh trên máy chủ">
                  <button type="button" role="tab" aria-selected={jobFilter === "active"} className={`filter-tab${jobFilter === "active" ? " is-active" : ""}`} onClick={() => setJobFilter("active")}>
                    Đang xử lý ({activeJobs.length})
                  </button>
                  <button type="button" role="tab" aria-selected={jobFilter === "all"} className={`filter-tab${jobFilter === "all" ? " is-active" : ""}`} onClick={() => setJobFilter("all")}>
                    Tất cả ({allJobs.length})
                  </button>
                </div>
              </div>
              {listedJobs.length === 0 ? (
                <p className="empty-state">{jobFilter === "active" ? "Không có lệnh đang chờ xử lý." : "Chưa có lệnh in trong 5 phút gần đây."}</p>
              ) : (
                <div className="job-list">{listedJobs.map((job) => <JobRow
                  key={job.id}
                  job={job}
                  actions={(
                    <div className="job-action-group">
                      <button type="button" className="button button-small button-subtle" onClick={() => setPreviewJob(job)}>Xem bản in</button>
                      {job.status === "UNCERTAIN" && (
                        <>
                          <button type="button" className="button button-small button-outline" disabled={pending} onClick={() => void resolveUncertain(job.id, "COMPLETED")}>Xác nhận đã in</button>
                          <button type="button" className="button button-small button-danger" disabled={pending} onClick={() => void resolveUncertain(job.id, "FAILED")}>Xác nhận chưa in</button>
                        </>
                      )}
                    </div>
                  )}
                />)}</div>
              )}
            </section>

            <details className="panel kiosk-card kiosk-details">
              <summary className="kiosk-summary">
                <span>Danh sách máy in & tự động in</span>
                <span className={`kiosk-mode-tag${standalone ? " is-kiosk" : ""}`}>
                  {printers.length > 0 ? `${printers.length} máy in · ` : ""}{standalone ? "App / Kiosk" : "Tab thường"}
                </span>
              </summary>
              <div className="kiosk-details-body">
                <form className="host-printer-add-row" onSubmit={(e) => void addManualPrinter(e)}>
                  <input
                    id="local-printer-name"
                    type="text"
                    placeholder="Thêm máy in (VD: EPSON L3210, Canon 2900…)"
                    value={printerDraft}
                    onChange={(e) => setPrinterDraft(e.currentTarget.value)}
                  />
                  <button type="submit" className="button button-small button-outline" disabled={!printerDraft.trim()}>+ Thêm</button>
                </form>
                {printers.length > 0 ? (
                  <ul className="host-printer-chips" aria-label="Danh sách máy in chia sẻ cho khách">
                    {printers.map((item) => (
                      <li key={item.name} className={`host-printer-chip${item.isDefault ? " is-default" : ""}`}>
                        <div className="host-printer-chip-info">
                          <strong>{item.name}</strong>
                          <span>{item.isDefault ? "Mặc định" : "Dự phòng"}{item.status ? ` · ${item.status}` : ""}</span>
                        </div>
                        <div className="host-printer-chip-actions">
                          {!item.isDefault && (
                            <button type="button" className="button button-small button-subtle" onClick={() => void setDefaultPrinterOption(item.name)}>
                              Đặt mặc định
                            </button>
                          )}
                          <button type="button" className="button button-small button-danger" aria-label={`Xóa ${item.name}`} onClick={() => void removePrinterOption(item.name)}>
                            ×
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="kiosk-note">Chưa có danh sách máy in riêng — khách sẽ gửi về máy in mặc định.</p>
                )}
                <div className="kiosk-actions">
                  <button type="button" className="button button-small button-outline" onClick={() => void scanWindowsPrinters()}>
                    {bridgeActive ? "Quét lại máy in Windows" : "Quét máy in Windows"}
                  </button>
                  <button type="button" className="button button-small button-primary" onClick={downloadKioskLauncher}>
                    Tải file mở In Tự Động (.bat)
                  </button>
                </div>
                {bridgeFeedback && (
                  <p className="kiosk-note" role="status"><strong>{bridgeFeedback}</strong></p>
                )}
                <p className="kiosk-note">
                  {bridgeActive
                    ? "Đã kết nối cầu nối Windows: tự đọc máy in thật và đồng bộ cho khách hàng chọn."
                    : <>Chạy file <code>.bat</code> để Windows tự quét máy in thật & tự động in, hoặc thêm tay tên máy in ở trên để khách chọn loại máy in.</>}
                </p>
              </div>
            </details>

            <p className="printer-time">
              Cập nhật gần nhất: {lastSyncedAt ? formatTime(lastSyncedAt) : "Đang kết nối…"}
            </p>
          </div>
        </div>
      )}
      {previewJob && <JobPreviewModal job={previewJob} role="printer" onClose={() => setPreviewJob(null)} />}
      {toasts.length > 0 && (
        <div className="floating-toast-stack" aria-live="polite" aria-label="Thông báo mới">
          {toasts.map((toast) => (
            <div key={toast.id} className={`floating-toast is-${toast.tone}`} role="status">
              <div className="floating-toast-body">
                <strong>{toast.title}</strong>
                <p>{toast.text}</p>
              </div>
              <button
                type="button"
                className="floating-toast-close"
                aria-label="Đóng thông báo"
                onClick={() => dismissToast(toast.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
