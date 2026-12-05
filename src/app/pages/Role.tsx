import { useEffect, useState } from "react";
import { printerAvailability, type Me } from "../device";
import type { UserRole } from "../types";

function DeviceGlyph({ type }: { type: Me["device"]["deviceType"] }) {
  if (type === "mobile") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="7" y="2.5" width="10" height="19" rx="2.2" />
        <path d="M11 18.5h2" />
      </svg>
    );
  }
  if (type === "tablet") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="3" width="16" height="18" rx="2.2" />
        <path d="M11.5 17.5h1" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="4" width="18" height="12.5" rx="2" />
      <path d="M8 20h8M12 16.5V20" />
    </svg>
  );
}

export function Role({ me, previous, onSelect, onDevices }: { me: Me; previous: UserRole | null; onSelect: (role: UserRole) => void; onDevices: () => void }) {
  const availability = printerAvailability(me);
  const validPrevious = previous === "sender" || previous === "printer" && availability === "available";
  const [automatic, setAutomatic] = useState(Boolean(validPrevious));
  const [role, setRole] = useState<UserRole | null>(validPrevious ? previous : null);
  useEffect(() => {
    if (!automatic || !role) return;
    const timer = window.setTimeout(() => onSelect(role), 1000);
    return () => window.clearTimeout(timer);
  }, [automatic, role, onSelect]);
  const reason = availability === "unsupported" ? "Máy in cần Chrome hoặc Edge trên máy tính." : "Chưa ghép nối. Nhờ quản trị viên tạo mã ghép nối trong mục Thiết bị.";
  return <main className="role-page">
    <header className="role-heading">
      <p className="eyebrow">Epson Temp Print</p>
      <h1>Thiết bị này dùng để làm gì?</h1>
      <p>Chọn vai trò để bắt đầu. Tên máy đã được cấp tự động.</p>
    </header>
    <section className="device-summary" aria-label="Thông tin thiết bị hiện tại">
      <span className="device-summary-icon" aria-hidden="true"><DeviceGlyph type={me.device.deviceType} /></span>
      <div className="device-summary-body">
        <strong>Máy này: {me.device.label}</strong>
        <p>Quản trị viên có thể đổi tên máy này</p>
      </div>
    </section>
    {automatic && <p className="notice role-auto-notice" role="status"><span>Đang mở vai trò đã chọn…</span> <button className="button button-small button-subtle" onClick={() => { setAutomatic(false); setRole(null); }}>Đổi vai trò</button></p>}
    <div className="role-cards" role="radiogroup" aria-label="Vai trò thiết bị">
      <label className={`role-card radio-card${role === "sender" ? " is-selected" : ""}`}>
        <div className="role-card-top">
          <span className="role-icon role-icon-send" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M12 16V5m0 0-4.5 4.5M12 5l4.5 4.5M4 19h16" /></svg>
          </span>
          <input type="radio" name="role" checked={role === "sender"} onChange={() => { setAutomatic(false); setRole("sender"); }} />
        </div>
        <h2>Máy con</h2>
        <p>Chọn tài liệu và gửi đến máy in đang hoạt động.</p>
      </label>
      <label className={`role-card radio-card${availability !== "available" ? " is-disabled" : ""}${role === "printer" ? " is-selected" : ""}`}>
        <div className="role-card-top">
          <span className="role-icon role-icon-printer" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M7 8V4h10v4M6 17H4.5A1.5 1.5 0 0 1 3 15.5v-5A1.5 1.5 0 0 1 4.5 9h15a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5H18" /><rect x="7" y="13.5" width="10" height="6.5" rx="1" /></svg>
          </span>
          <input type="radio" name="role" checked={role === "printer"} disabled={availability !== "available"} onChange={() => { setAutomatic(false); setRole("printer"); }} />
        </div>
        <h2>Máy in</h2>
        <p>{availability === "available" ? "Đã ghép nối. Máy này có thể nhận lệnh in Epson." : reason}</p>
      </label>
    </div>
    <div className="role-actions">
      <div className="role-actions-main">
        <button className="button button-primary" disabled={!role} onClick={() => role && onSelect(role)}>{role === "printer" ? "Đặt làm máy in" : "Vào trang gửi"}</button>
        {!role && <p className="role-hint">Chọn một vai trò để tiếp tục.</p>}
      </div>
      {me.isAdmin && <button className="button button-subtle" onClick={onDevices}>Quản lý thiết bị</button>}
    </div>
    <p className="role-footnote" title="Mỗi lần mở cửa sổ ẩn danh hoặc xóa cookie là một thiết bị mới. Máy in mất cookie phải ghép nối lại.">ⓘ Cửa sổ ẩn danh hoặc xóa cookie sẽ tạo thiết bị mới. Máy in cần ghép nối lại.</p>
  </main>;
}

