import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { Role } from "./pages/Role";
import { copyText, printerAvailability, takeHostCode, takePairCode, type Me } from "./device";
import { apiRequest, initializeDevice, errorMessage, type ApiError, type UserRole } from "./types";

const Send = lazy(() => import("./pages/Send").then((module) => ({ default: module.Send })));
const Printer = lazy(() => import("./pages/Printer").then((module) => ({ default: module.Printer })));

takePairCode(window.location, window.history);
const initialHostCode = takeHostCode(window.location);

function takePcName(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const pc = params.get("pc")?.trim() ?? "";
    if (!params.has("pc")) return "";
    params.delete("pc");
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
    return [...pc].slice(0, 40).join("");
  } catch {
    return "";
  }
}
const initialPcName = takePcName();

function takeScannedPrinters(): void {
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get("printers")?.trim() ?? "";
    if (!params.has("printers")) return;
    params.delete("printers");
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
    if (!raw) return;
    const b64 = raw.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(raw.length / 4) * 4, "=");
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { printers?: unknown[] } | unknown[];
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.printers) ? parsed.printers : [];
    if (list.length > 0) {
      localStorage.setItem("etp:host_printers", JSON.stringify(list));
    }
  } catch {
    // Ignore malformed printers query.
  }
}
function takeBridgeToken(): void {
  try {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("bridgeToken")?.trim() ?? "";
    if (!params.has("bridgeToken")) return;
    params.delete("bridgeToken");
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
    if (token) {
      sessionStorage.setItem("etp:bridge_token", token);
    }
  } catch {
    // Ignore bridge token query error.
  }
}
takeScannedPrinters();
takeBridgeToken();

function savedRole(): UserRole | null {
  try {
    localStorage.removeItem("epson-temp-print:device");
    localStorage.removeItem("etp:role");
    const params = new URLSearchParams(window.location.search);
    if (window.location.pathname === "/in" && params.get("kiosk") === "1") {
      params.delete("kiosk");
      const query = params.toString();
      window.history.replaceState(null, "", `/in${query ? `?${query}` : ""}`);
      sessionStorage.setItem("etp:role", "printer");
      sessionStorage.setItem("etp:kiosk", "1");
      return "printer";
    }
    const value = sessionStorage.getItem("etp:role");
    if (value === "sender" || value === "printer") return value;
    if (initialHostCode && window.location.pathname === "/gui") {
      sessionStorage.setItem("etp:role", "sender");
      return "sender";
    }
    return null;
  } catch {
    return initialHostCode && window.location.pathname === "/gui" ? "sender" : null;
  }
}

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [role, setRole] = useState<UserRole | null>(savedRole);
  const [path, setPath] = useState(window.location.pathname);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const pcSynced = useRef(false);

  const reload = useCallback(async () => {
    const result = await apiRequest<{ data: Me }>("/api/me");
    setMe(result.data);
  }, []);

  const boot = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      await initializeDevice();
      if (initialPcName && !pcSynced.current) {
        pcSynced.current = true;
        await apiRequest("/api/me", { method: "PATCH", body: JSON.stringify({ label: initialPcName }) }).catch(() => undefined);
      }
      try {
        await reload();
      } catch (cause) {
        if ((cause as ApiError).code === "NO_DEVICE") {
          throw new Error("Trình duyệt đang chặn cookie. Hãy bật cookie cho trang web này rồi thử lại.");
        }
        throw cause;
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [reload]);

  useEffect(() => {
    void boot();
    const onPopState = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [boot]);

  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") void reload().catch(() => undefined); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("etp:device-changed", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("etp:device-changed", refresh);
    };
  }, [reload]);

  const selectRole = useCallback((next: UserRole) => {
    try { sessionStorage.setItem("etp:role", next); } catch { /* Optional session storage. */ }
    const destination = next === "sender" ? "/gui" : "/in";
    window.history.pushState(null, "", destination);
    setRole(next);
    setPath(destination);
  }, []);

  const changeRole = useCallback(() => {
    try { sessionStorage.removeItem("etp:role"); } catch { /* Optional session storage. */ }
    window.history.pushState(null, "", "/");
    setRole(null);
    setPath("/");
  }, []);

  useEffect(() => {
    if (!role) {
      if (path !== "/") {
        window.history.replaceState(null, "", "/");
        setPath("/");
      }
      return;
    }
    const target = role === "sender" ? "/gui" : "/in";
    if (path !== "/" && path !== target) {
      window.history.replaceState(null, "", target);
      setPath(target);
    }
  }, [path, role]);

  if (loading) {
    return (
      <main className="role-page" aria-busy="true" aria-label="Đang nhận diện thiết bị">
        <div className="skeleton skeleton-heading" />
        <div className="skeleton" />
        <div className="skeleton skeleton-card" />
        <p role="status">Đang nhận diện thiết bị…</p>
      </main>
    );
  }

  if (error || !me) {
    return (
      <main className="role-page">
        <h1>Không thể khởi tạo thiết bị</h1>
        <p role="alert" className="notice notice-error">{error}</p>
        <button className="button button-primary" onClick={() => void boot()}>Thử lại</button>
      </main>
    );
  }

  const banner = me.inApp && (
    <aside className="notice notice-warning in-app" role="alert">
      Bạn đang mở trong ứng dụng. Việc chọn file có thể lỗi. Hãy mở bằng Chrome hoặc Safari.{" "}
      <button
        className="button button-subtle"
        onClick={() => void copyText(window.location.origin + window.location.pathname)
          .then(() => setCopied("Đã sao chép liên kết"))
          .catch((cause) => setCopied(errorMessage(cause)))}
      >
        Sao chép liên kết
      </button>
      <span role="status">{copied}</span>
    </aside>
  );

  if (path === "/" || !role) {
    return <>{banner}<Role me={me} previous={initialHostCode ? "sender" : role} onSelect={selectRole} onRefreshDevice={reload} /></>;
  }

  if (role === "printer" && printerAvailability(me) !== "available") {
    return (
      <>
        {banner}
        <main className="role-page">
          <h1>Không hỗ trợ máy chủ</h1>
          <p className="notice notice-warning" role="alert">Máy chủ cần mở trên trình duyệt máy tính.</p>
          <button className="button button-outline" onClick={changeRole}>Về chọn vai trò</button>
        </main>
      </>
    );
  }

  const pageFallback = (
    <main className="single-page" aria-busy="true">
      <div className="skeleton skeleton-heading" />
      <div className="skeleton skeleton-card" />
    </main>
  );

  return (
    <>
      {banner}
      <Suspense fallback={pageFallback}>
        {role === "printer"
          ? <Printer hostName={me.device.label} onChangeDevice={changeRole} onRefreshDevice={reload} />
          : <Send hostName={me.device.label} initialHostCode={initialHostCode} onChangeRole={changeRole} onRefreshDevice={reload} />}
      </Suspense>
    </>
  );
}
