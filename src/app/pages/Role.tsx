import { useState } from "react";
import { apiRequest, errorMessage, type UserRole } from "../types";

export function Role({ onSelect }: { onSelect: (value: { role: UserRole; hostName: string }) => void }) {
  const [hostName, setHostName] = useState("");
  const [adminCode, setAdminCode] = useState("");
  const [pending, setPending] = useState<UserRole | null>(null);
  const [error, setError] = useState("");

  async function choose(role: UserRole) {
    if (!hostName.trim()) {
      setError("Vui lòng nhập tên máy trước khi tiếp tục.");
      return;
    }
    if (role === "printer" && !adminCode.trim()) {
      setError("Cần mã xác nhận quản trị để bật máy in.");
      return;
    }
    setPending(role);
    setError("");
    try {
      if (role === "sender") {
        await apiRequest("/api/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role, hostName }),
        });
      } else {
        await apiRequest("/api/printer/activate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ hostName, code: adminCode }),
        });
      }
      onSelect({ role, hostName: hostName.trim() });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(null);
    }
  }

  return (
    <main className="role-page">
      <header className="role-heading">
        <p className="eyebrow">Epson Temp Print</p>
        <h1>Máy tính này dùng để làm gì?</h1>
        <p>Chọn một lần, lần sau tự vào đúng trang.</p>
      </header>

      <div className="host-field role-host-field">
        <label htmlFor="host-name">Tên máy này <span>(bắt buộc)</span></label>
        <input id="host-name" value={hostName} maxLength={64} autoComplete="organization-title" onChange={(event) => setHostName(event.currentTarget.value)} />
        <p>Giúp nhận biết lệnh in gửi từ máy này.</p>
      </div>

      <div className="role-cards">
        <section className="role-card">
          <span className="role-icon role-icon-send" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 16V4m0 0L7 9m5-5 5 5M4 20h16" /></svg></span>
          <h2>Máy con</h2>
          <p>Gửi tài liệu cần in. Chọn tệp và tùy chọn rồi gửi đến máy in đang hoạt động.</p>
          <button className="button button-primary" disabled={pending !== null} onClick={() => void choose("sender")}>
            {pending === "sender" ? "Đang kết nối…" : "Vào trang gửi"}
          </button>
        </section>

        <section className="role-card">
          <span className="role-icon role-icon-printer" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6z" /><path d="M18 12h.01" /></svg></span>
          <h2>Máy in</h2>
          <p>Máy đang kết nối máy in Epson. Duy trì lease hoạt động khi trang này còn mở.</p>
          <div className="field-stack">
            <label htmlFor="admin-code">Mã xác nhận quản trị</label>
            <input id="admin-code" type="password" autoComplete="current-password" value={adminCode} onChange={(event) => setAdminCode(event.currentTarget.value)} />
          </div>
          <button className="button button-outline" disabled={pending !== null} onClick={() => void choose("printer")}>
            {pending === "printer" ? "Đang kết nối…" : "Đặt làm máy in"}
          </button>
        </section>
      </div>

      {error && <p className="notice notice-error role-error" role="alert">{error}</p>}
      <p className="role-footnote">Tên máy được gửi kèm lệnh để nhận biết thiết bị.</p>
    </main>
  );
}
