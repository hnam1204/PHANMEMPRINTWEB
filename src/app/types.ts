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
  status: JobStatus;
  attemptCount: number;
  createdAt: number;
  expiresAt: number;
  claimedAt: number | null;
  leaseExpiresAt: number | null;
}

export interface ApiError extends Error {
  status?: number;
  code?: string;
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { ...init, credentials: "same-origin", cache: "no-store" });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const errorBody = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
    const info = typeof errorBody.error === "object" && errorBody.error !== null
      ? errorBody.error as Record<string, unknown>
      : {};
    const error = new Error(typeof info.message === "string" ? info.message : "Không thể kết nối máy chủ.") as ApiError;
    error.status = response.status;
    error.code = typeof info.code === "string" ? info.code : undefined;
    throw error;
  }
  return body as T;
}

export function errorMessage(error: unknown): string {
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
