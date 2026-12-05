import { useEffect, useState } from "react";
import { copyText } from "../device";
import { apiRequest, errorMessage, remainingLabel } from "../types";
import { Modal } from "./Modal";
export interface PairCode { code: string; expiresAt: number }

export function PairCodeDialog({ initial, onClose, onChange }: { initial: PairCode; onClose: () => void; onChange: () => void }) {
  const [pair, setPair] = useState(initial);
  const [now, setNow] = useState(Date.now());
  const [message, setMessage] = useState(""); const [error, setError] = useState(""); const [busy, setBusy] = useState(false); const [revoked, setRevoked] = useState(false);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  const expired = pair.expiresAt * 1000 <= now || revoked;
  const link = `${window.location.origin}/in#pair=${pair.code}`;
  const chrome = `"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --kiosk-printing --app=${link}`;
  const edge = `"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --kiosk-printing --app=${link}`;
  async function copy(value: string) { setError(""); try { await copyText(value); setMessage("Đã sao chép."); } catch (cause) { setError(errorMessage(cause)); } }
  async function change(create: boolean) {
    setBusy(true); setError("");
    try {
      if (create) { const result = await apiRequest<{ data: PairCode }>("/api/admin/pair-codes", { method: "POST" }); setPair(result.data); setRevoked(false); setMessage(""); }
      else { await apiRequest("/api/admin/pair-codes", { method: "DELETE" }); setRevoked(true); setMessage("Đã thu hồi mã."); }
      onChange();
    } catch (cause) { setError(errorMessage(cause)); } finally { setBusy(false); }
  }
  return <Modal title="Ghép nối máy in" onClose={() => { if (!busy) onClose(); }}>
    <p>Mã chỉ hiện một lần. Đóng hộp thoại là không xem lại được.</p>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    {message && <p className="notice notice-success" role="status">{message}</p>}
    {expired ? <><p className="notice notice-warning">{revoked ? "Mã đã được thu hồi." : "Mã đã hết hạn."}</p><button className="button button-primary" disabled={busy} onClick={() => void change(true)}>{busy ? "Đang tạo…" : "Tạo mã mới"}</button></> : <>
      <strong className="pair-code" aria-label={`Mã ghép nối ${pair.code}`}>{pair.code.slice(0, 3)} {pair.code.slice(3)}</strong>
      <p className="pair-time">Còn {remainingLabel(pair.expiresAt)}</p>
      <div className="pair-actions"><button className="button button-primary" onClick={() => void copy(link)}>Sao chép liên kết ghép nối</button><button className="button button-outline" onClick={() => window.location.assign(link)}>Ghép máy này ngay</button><button className="button button-outline" onClick={() => void copy(pair.code)}>Sao chép mã</button><button className="button button-outline" onClick={() => void copy(chrome)}>Sao chép lệnh Chrome</button><button className="button button-outline" onClick={() => void copy(edge)}>Sao chép lệnh Edge</button><button className="button button-danger" disabled={busy} onClick={() => void change(false)}>Thu hồi mã</button></div>
      <p className="form-footnote">Mở liên kết hoặc shortcut trên máy in. Không cần nhập mã. Đường dẫn Chrome/Edge trong lệnh là gợi ý có thể chỉnh.</p>
    </>}
  </Modal>;
}
