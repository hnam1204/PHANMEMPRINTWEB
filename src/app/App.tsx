import { useEffect, useState } from "react";
import { Layout } from "./components/Layout";
import { Role } from "./pages/Role";
import { Send } from "./pages/Send";
import { Printer } from "./pages/Printer";
import { JobsPage } from "./pages/Jobs";
import { Settings } from "./pages/Settings";
import type { UserRole } from "./types";

interface DevicePreferences {
  role: UserRole;
  hostName: string;
}

function readPreferences(): DevicePreferences | null {
  try {
    const raw = localStorage.getItem("epson-temp-print:device");
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const item = value as Record<string, unknown>;
    if ((item.role !== "sender" && item.role !== "printer") || typeof item.hostName !== "string" || !item.hostName.trim()) return null;
    return { role: item.role, hostName: item.hostName };
  } catch {
    return null;
  }
}

export function App() {
  const [preferences, setPreferences] = useState<DevicePreferences | null>(readPreferences);
  const [path, setPath] = useState(window.location.pathname);

  useEffect(() => {
    const updatePath = () => setPath(window.location.pathname);
    window.addEventListener("popstate", updatePath);
    return () => window.removeEventListener("popstate", updatePath);
  }, []);

  function selectDevice(next: DevicePreferences) {
    localStorage.setItem("epson-temp-print:device", JSON.stringify(next));
    setPreferences(next);
    navigate(next.role === "sender" ? "/gui" : "/in");
  }

  function updateHostName(hostName: string) {
    if (!preferences) return;
    const next = { ...preferences, hostName };
    localStorage.setItem("epson-temp-print:device", JSON.stringify(next));
    setPreferences(next);
  }

  function navigate(destination: string) {
    if (destination !== window.location.pathname) window.history.pushState({}, "", destination);
    setPath(destination);
  }

  function resetDevice() {
    localStorage.removeItem("epson-temp-print:device");
    setPreferences(null);
    navigate("/");
  }

  if (!preferences) return <Role onSelect={selectDevice} />;
  if (preferences.role === "printer" && path === "/in") {
    return <Printer hostName={preferences.hostName} onChangeDevice={resetDevice} />;
  }

  const activePath = ["/gui", "/queue", "/history", "/settings"].includes(path)
    ? path
    : preferences.role === "sender" ? "/gui" : "/in";
  if (activePath !== path) navigate(activePath);

  return (
    <Layout role={preferences.role} hostName={preferences.hostName} activePath={activePath} onNavigate={navigate}>
      {activePath === "/gui" && <Send hostName={preferences.hostName} onPrinter={() => navigate("/in")} />}
      {activePath === "/queue" && <JobsPage mode="queue" role={preferences.role} />}
      {activePath === "/history" && <JobsPage mode="history" role={preferences.role} />}
      {activePath === "/settings" && (
        <Settings role={preferences.role} hostName={preferences.hostName} onHostNameChange={updateHostName} onChangeDevice={resetDevice} />
      )}
    </Layout>
  );
}
