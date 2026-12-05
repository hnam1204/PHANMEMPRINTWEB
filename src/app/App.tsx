import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { Layout } from "./components/Layout";
import { PrinterGate } from "./components/PrinterGate";
import { Role } from "./pages/Role";
import { Send } from "./pages/Send";
import { copyText, takeHostCode, takePairCode, type Me } from "./device";
import { apiRequest, initializeDevice, errorMessage, type ApiError, type UserRole } from "./types";

const Printer = lazy(() => import("./pages/Printer").then((module) => ({ default: module.Printer })));
const JobsPage = lazy(() => import("./pages/Jobs").then((module) => ({ default: module.JobsPage })));
const Settings = lazy(() => import("./pages/Settings").then((module) => ({ default: module.Settings })));

takePairCode(window.location, window.history);
const initialHostCode = takeHostCode(window.location);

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
  const reload = useCallback(async () => { const result = await apiRequest<{ data: Me }>("/api/me"); setMe(result.data); }, []);
  const boot = useCallback(async () => {
    setLoading(true); setError("");
    try {
      await initializeDevice();
      try { await reload(); } catch (cause) {
        if ((cause as ApiError).code === "NO_DEVICE") throw new Error("COOKIES_BLOCKED: Hãy bật cookie cho website rồi thử lại.");
        throw cause;
      }
    } catch (cause) { setError(errorMessage(cause)); } finally { setLoading(false); }
  }, [reload]);

  useEffect(() => {
    void boot();
    const listener = () => setPath(window.location.pathname);
    window.addEventListener("popstate", listener);
    return () => window.removeEventListener("popstate", listener);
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

  const navigate = useCallback((destination: string) => {
    window.history.pushState(null, "", destination);
    setPath(destination);
  }, []);

  const selectRole = useCallback((next: UserRole) => {
    try { sessionStorage.setItem("etp:role", next); } catch { /* Optional session storage. */ }
    setRole(next);
    navigate(next === "sender" ? "/gui" : "/in");
  }, [navigate]);

  const changeRole = useCallback(() => {
    try { sessionStorage.removeItem("etp:role"); } catch { /* Optional session storage. */ }
    setRole(null);
    navigate("/");
  }, [navigate]);

  useEffect(() => {
    if (path !== "/" && !role) {
      window.history.replaceState(null, "", "/");
      setPath("/");
      return;
    }
    if (path === "/in" && role !== "printer") {
      window.history.replaceState(null, "", "/");
      setPath("/");
      return;
    }
    if (path === "/gui" && role !== "sender") {
      window.history.replaceState(null, "", "/");
      setPath("/");
    }
  }, [path, role]);

  if (loading) return <main className="role-page" aria-busy="true" aria-label="Đang nhận diện thiết bị"><div className="skeleton skeleton-heading" /><div className="skeleton" /><div className="skeleton skeleton-card" /><p role="status">Đang nhận diện thiết bị…</p></main>;
  if (error || !me) return <main className="role-page"><h1>Không thể khởi tạo thiết bị</h1><p role="alert" className="notice notice-error">{error}</p><button className="button button-primary" onClick={() => void boot()}>Thử lại</button></main>;
  const banner = me.inApp && <aside className="notice notice-warning in-app" role="alert">Bạn đang mở trong ứng dụng. Việc chọn file có thể lỗi. Hãy mở bằng Chrome hoặc Safari. <button className="button button-subtle" onClick={() => void copyText(window.location.origin + window.location.pathname).then(() => setCopied("Đã sao chép liên kết")).catch(cause => setCopied(errorMessage(cause)))}>Sao chép liên kết</button><span role="status">{copied}</span></aside>;

  if (path === "/" || !role || (path === "/in" && role !== "printer") || (path === "/gui" && role !== "sender")) {
    return <>{banner}<Role me={me} previous={initialHostCode ? "sender" : role} onSelect={selectRole} /></>;
  }

  const pageFallback = <section className="page-content" aria-busy="true"><div className="skeleton skeleton-card" /></section>;
  if (path === "/in") {
    return <>{banner}<PrinterGate me={me}><Suspense fallback={pageFallback}><Printer hostName={me.device.label} onChangeDevice={changeRole} onRefreshDevice={reload} /></Suspense></PrinterGate></>;
  }
  return <>{banner}<Layout role={role} hostName={me.device.label} activePath={path} onNavigate={navigate}>
    <Suspense fallback={pageFallback}>
      {path === "/gui" ? <Send hostName={me.device.label} initialHostCode={initialHostCode} /> : path === "/queue" || path === "/history" ? <JobsPage mode={path === "/queue" ? "queue" : "history"} role={role} /> : path === "/settings" ? <Settings me={me} role={role} onChangeDevice={changeRole} /> : <section><h1>Không tìm thấy trang</h1><a href="/">Chọn vai trò</a></section>}
    </Suspense>
  </Layout></>;
}
