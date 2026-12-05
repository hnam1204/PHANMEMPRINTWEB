import { useCallback, useEffect, useState } from "react";
import { apiRequest, errorMessage } from "../types";
import type { Me } from "../device";
import { Modal } from "../components/Modal";
import { PairCodeDialog, type PairCode } from "../components/PairCodeDialog";
import { DeviceRow, type AdminDevice } from "../components/DeviceRow";

export function Devices({ me, reloadMe }: { me: Me; reloadMe: () => Promise<void> }) {
  if (!me.isAdmin) return <section className="page-content"><h1>Không có quyền</h1><p role="alert" className="notice notice-error">Chỉ quản trị viên mới được quản lý thiết bị.</p><a className="button button-outline" href="/gui">Về trang gửi</a></section>;
  return <DeviceManager me={me} reloadMe={reloadMe} />;
}
function DeviceManager({ me, reloadMe }: { me: Me; reloadMe: () => Promise<void> }) {
  const [devices, setDevices] = useState<AdminDevice[]>([]);
  const [pair, setPair] = useState<PairCode | null>(null);
  const [activeCode, setActiveCode] = useState<number | null>(null);
  const [error, setError] = useState(""); const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true); const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [confirm, setConfirm] = useState<{ device: AdminDevice; action: "unpair" | "delete" } | null>(null);
  const refresh = useCallback(async () => {
    try {
      const result = await apiRequest<{ data: { devices: AdminDevice[]; activePairCodeExpiresAt: number | null } }>("/api/admin/devices");
      setDevices(result.data.devices); setActiveCode(result.data.activePairCodeExpiresAt);
    } catch (cause) { setError(errorMessage(cause)); } finally { setLoading(false); }
  }, []);
  useEffect(() => {
    void refresh();
    const onVisible = () => { if (document.visibilityState === "visible") { setNow(Date.now()); void refresh(); } };
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") { setNow(Date.now()); void refresh(); } }, 30000);
    return () => { document.removeEventListener("visibilitychange", onVisible); window.clearInterval(timer); };
  }, [refresh]);
  async function createCode() {
    setBusy(true); setError("");
    try { const result = await apiRequest<{ data: PairCode }>("/api/admin/pair-codes", { method: "POST" }); setPair(result.data); await refresh(); }
    catch (cause) { setError(errorMessage(cause)); } finally { setBusy(false); }
  }
  async function revoke() {
    setBusy(true); setError("");
    try { await apiRequest("/api/admin/pair-codes", { method: "DELETE" }); setMessage("Đã thu hồi mã đang hiệu lực."); await refresh(); }
    catch (cause) { setError(errorMessage(cause)); } finally { setBusy(false); }
  }
  async function save(id: string, label: string): Promise<boolean> {
    if (busy) return false;
    setBusy(true); setError("");
    try { await apiRequest(`/api/admin/devices/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ label }) }); await refresh(); await reloadMe(); setMessage("Đã đổi tên thiết bị."); return true; }
    catch (cause) { setError(errorMessage(cause)); return false; } finally { setBusy(false); }
  }
  async function execute() {
    if (!confirm || busy) return;
    setBusy(true); setError("");
    try {
      await apiRequest(`/api/admin/devices/${encodeURIComponent(confirm.device.id)}${confirm.action === "unpair" ? "/unpair" : ""}`, { method: confirm.action === "unpair" ? "POST" : "DELETE" });
      if (confirm.action === "delete" && confirm.device.id === me.device.id) { window.location.assign("/"); return; }
      setMessage(confirm.action === "unpair" ? "Đã hủy ghép nối và nhả khóa máy in." : "Đã xóa thiết bị."); setConfirm(null); await refresh(); await reloadMe();
    } catch (cause) { setError(errorMessage(cause)); setConfirm(null); } finally { setBusy(false); }
  }
  return <section className="page-content">
    <header className="page-header"><div><p className="eyebrow">Quản trị · {devices.length}/500 thiết bị</p><h1>Thiết bị</h1></div><button className="button button-primary" disabled={busy} onClick={() => void createCode()}>{busy ? "Đang xử lý…" : "Tạo mã ghép máy in"}</button></header>
    {error && <p className="notice notice-error" role="alert">{error} <button className="button button-subtle" onClick={() => void refresh()}>Thử lại</button></p>}
    {message && <p className="notice notice-success" role="status">{message}</p>}
    {activeCode && activeCode * 1000 > now && !pair && <aside className="notice notice-warning">Có mã đang hiệu lực. Mã cũ không thể xem lại. Tạo mã mới sẽ thu hồi mã cũ. <button className="button button-subtle" disabled={busy} onClick={() => void revoke()}>Thu hồi mã đang hiệu lực</button></aside>}
    {loading ? <div className="skeleton skeleton-card" role="status" aria-label="Đang tải thiết bị" /> : devices.length === 0 ? <p className="panel">Chưa có thiết bị.</p> : <div className="panel devices-panel"><table className="devices-table"><caption className="visually-hidden">Danh sách thiết bị đã đăng ký</caption><thead><tr><th>Tên</th><th>Loại</th><th>Vai trò</th><th>Lần cuối thấy</th><th>Hành động</th></tr></thead><tbody>{devices.map(device => <DeviceRow key={device.id} device={device} currentId={me.device.id} now={now} busy={busy} save={save} action={(device, action) => setConfirm({ device, action })} />)}</tbody></table></div>}
    {pair && <PairCodeDialog initial={pair} onClose={() => { setPair(null); void refresh(); }} onChange={() => void refresh()} />}
    {confirm && <Modal title={confirm.action === "delete" ? "Xóa thiết bị?" : "Hủy ghép nối?"} onClose={() => { if (!busy) setConfirm(null); }}><p><strong>{confirm.device.label}</strong></p><p>{confirm.action === "delete" ? "Cookie cũ sẽ mất hiệu lực. Lần truy cập sau tạo thiết bị mới; máy in cần ghép nối lại." : "Thiết bị sẽ mất quyền nhận lệnh và nhả khóa máy in ngay."}</p><div className="settings-actions"><button className="button button-danger" disabled={busy} onClick={() => void execute()}>{busy ? "Đang xử lý…" : "Xác nhận"}</button><button className="button button-outline" disabled={busy} onClick={() => setConfirm(null)}>Hủy</button></div></Modal>}
  </section>;
}
