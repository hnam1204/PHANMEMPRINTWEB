import { printerSessionId } from "./device";
export type UserRole = "sender" | "printer";

export type JobStatus =
  | "QUEUED"
  | "CLAIMED"
  | "PRINTING"
  | "UNCERTAIN"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED"
  | "EXPIRED";

export interface HostPrinterOption {
  name: string;
  isDefault?: boolean;
  status?: string | null;
}

export interface ConnectedSenderInfo {
  id: string;
  label: string;
  os: string | null;
  browser: string | null;
  deviceType: "desktop" | "mobile" | "tablet" | "unknown";
  connectedAt: number;
}

export interface PrintSettings {
  printerName?: string;
  paperSize: "A3" | "A4" | "A5" | "Letter" | "Legal";
  pageRange: "all" | "odd" | "even" | "custom";
  pageRangeText: string;
  pagesPerSheet: 1 | 2 | 4 | 6 | 9;
  margin: "default" | "none" | "minimum" | "custom";
  marginMm: number;
  scaleMode: "default" | "fit-printable" | "fit-page" | "custom";
  scalePercent: number;
  duplex: "one-sided" | "long-edge" | "short-edge";
}

export interface Job {
  id: string;
  hostName: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  copies: number;
  paperSize: string;
  orientation: string;
  colorMode: string;
  printSettings?: PrintSettings;
  status: JobStatus;
  attemptCount: number;
  createdAt: number;
  expiresAt: number;
  claimedAt: number | null;
  leaseExpiresAt: number | null;
}

export function formatPrintSummary(job: Pick<Job, "copies" | "paperSize" | "orientation" | "colorMode" | "printSettings">): string {
  const parts = [
    `${job.copies} bản`,
    job.paperSize,
    job.orientation === "PORTRAIT" ? "Khổ dọc" : "Khổ ngang",
    job.colorMode === "MONO" ? "Đen trắng" : "Màu",
  ];
  const s = job.printSettings;
  if (s) {
    if (s.printerName) parts.unshift(`Máy in: ${s.printerName}`);
    if (s.pageRange === "odd") parts.push("Trang lẻ");
    else if (s.pageRange === "even") parts.push("Trang chẵn");
    else if (s.pageRange === "custom" && s.pageRangeText) parts.push(`Trang ${s.pageRangeText}`);
    if (s.pagesPerSheet > 1) parts.push(`${s.pagesPerSheet} trang/tờ`);
    if (s.duplex === "long-edge") parts.push("2 mặt (cạnh dài)");
    else if (s.duplex === "short-edge") parts.push("2 mặt (cạnh ngắn)");
    if (s.margin === "none") parts.push("Không lề");
    else if (s.margin === "minimum") parts.push("Lề tối thiểu");
    else if (s.margin === "custom") parts.push(`Lề ${s.marginMm}mm`);
    if (s.scaleMode === "fit-printable") parts.push("Vừa vùng in");
    else if (s.scaleMode === "fit-page") parts.push("Vừa trang");
    else if (s.scaleMode === "custom") parts.push(`Tỷ lệ ${s.scalePercent}%`);
  }
  return parts.join(" · ");
}

export interface ApiError extends Error {
  status?: number;
  code?: string;
  retryAfter?: number;
}

export async function apiRequest<T>(path: string, init: RequestInit = {}, retryDevice = true): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.method && init.method !== "GET") {
    headers.set("Content-Type", "application/json");
    if (!init.body) init = { ...init, body: "{}" };
  }
  if (path.startsWith("/api/printer/")) headers.set("X-Printer-Session", printerSessionId);
  const response = await fetch(path, { ...init, headers, credentials: "same-origin", cache: "no-store" });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const errorBody = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
    const info = typeof errorBody.error === "object" && errorBody.error !== null
      ? errorBody.error as Record<string, unknown>
      : {};
    const error = new Error(typeof info.message === "string" ? info.message : "Không thể kết nối máy chủ.") as ApiError;
    if (typeof info.holderHost === "string" && info.holderHost) error.message += ` Máy đang giữ khóa: ${info.holderHost}`;
    error.status = response.status;
    error.code = typeof info.code === "string" ? info.code : undefined;
    error.retryAfter = Number(response.headers.get("Retry-After")) || undefined;
    if (error.code === "NO_DEVICE" && retryDevice && path !== "/api/device/init" && path !== "/api/me") {
      await initializeDevice();
      if (typeof window !== "undefined") window.dispatchEvent(new Event("etp:device-changed"));
      return apiRequest<T>(path, init, false);
    }
    throw error;
  }
  return body as T;
}

let initialization: Promise<void> | null = null;
export function initializeDevice(): Promise<void> {
  if (!initialization) {
    initialization = apiRequest("/api/device/init", { method: "POST", body: JSON.stringify({ touch_points: navigator.maxTouchPoints || 0 }) }, false)
      .then(() => undefined).finally(() => { initialization = null; });
  }
  return initialization;
}

export function isNetworkError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if (!(error instanceof Error)) return false;
  const api = error as ApiError;
  if (api.status !== undefined || api.code !== undefined) return false;
  return /Failed to fetch|NetworkError|Load failed|ERR_NETWORK/i.test(error.message);
}

export function errorMessage(error: unknown): string {
  if (isNetworkError(error)) {
    return "Mất kết nối mạng tới máy chủ (đổi mạng hoặc bị chặn truy cập mạng). Đang tự thử kết nối lại…";
  }
  return error instanceof Error ? error.message : "Đã xảy ra lỗi. Vui lòng thử lại.";
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}

export function formatTime(seconds: number): string {
  return new Intl.DateTimeFormat("vi-VN", { hour: "2-digit", minute: "2-digit" }).format(new Date(seconds * 1000));
}

export function remainingLabel(expiresAt: number): string {
  const seconds = Math.max(0, expiresAt - Math.floor(Date.now() / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("Không thể đọc nội dung tệp."));
        return;
      }
      const comma = reader.result.indexOf(",");
      resolve(comma >= 0 ? reader.result.slice(comma + 1) : reader.result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("Không thể đọc nội dung tệp."));
    reader.readAsDataURL(file);
  });
}
