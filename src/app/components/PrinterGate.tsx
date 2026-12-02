import { useEffect, useRef, useState, type ReactNode } from "react";
import { printerAvailability, type Me } from "../device";
import { apiRequest, errorMessage, type ApiError } from "../types";

let pairingAttempt: { code: string; request: Promise<unknown> } | null = null;
export function PrinterGate({ me, code, reload, children }: { me: Me; code: string | null; reload: () => Promise<void>; children: ReactNode }) {
  const [state, setState] = useState(code !== null ? "pairing" : "idle");
  const [error, setError] = useState("");
  const [lockedUntil, setLockedUntil] = useState(0);
  const [now, setNow] = useState(Date.now());
  const started = useRef(false);
  useEffect(() => {
    if (code === null || started.current) return;
    started.current = true;
    if (!pairingAttempt || pairingAttempt.code !== code) pairingAttempt = { code, request: apiRequest("/api/printer/pair", { method: "POST", body: JSON.stringify({ code }) }) };
    void pairingAttempt.request.then(async () => {
      await reload(); setState("success");
      window.setTimeout(() => setState("idle"), 2000);
    }).catch((cause: ApiError) => {
      setError(errorMessage(cause)); setState("error");
      if (cause.code === "PAIR_LOCKED") setLockedUntil(Date.now() + (cause.retryAfter ?? 900) * 1000);
    });
  }, [code, reload]);
  useEffect(() => {
    if (!lockedUntil) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [lockedUntil]);
  if (state === "pairing" || state === "success" || state === "error") return <main className="role-page"><h1>Ghép nối máy in</h1><p className={`notice ${state === "error" ? "notice-error" : state === "success" ? "notice-success" : ""}`} role={state === "error" ? "alert" : "status"}>{state === "pairing" ? "◌ Đang ghép nối…" : state === "success" ? "Đã ghép nối. Đang mở màn hình in…" : error}</p>{lockedUntil > now && <p>Thử lại sau {Math.ceil((lockedUntil - now) / 1000)} giây.</p>}{state === "error" && <p>Nhờ quản trị viên tạo liên kết ghép nối mới trong mục Thiết bị.</p>}<a href="/">Đổi vai trò</a></main>;
  const availability = printerAvailability(me);
  if (availability !== "available") return <main className="role-page"><h1>Thiết lập máy in</h1><p className="notice" role="alert">{availability === "unsupported" ? "Máy in cần Chrome hoặc Edge trên máy tính." : "Chưa ghép nối. Nhờ quản trị viên tạo mã ghép nối trong mục Thiết bị rồi mở liên kết hoặc shortcut trên máy này."}</p><a href="/">Về chọn vai trò</a>{me.isAdmin && <p><a href="/devices">Quản lý thiết bị</a></p>}</main>;
  return children;
}

