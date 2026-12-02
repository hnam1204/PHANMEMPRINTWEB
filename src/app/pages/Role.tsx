import { useEffect, useState } from "react";
import { deviceIcon, printerAvailability, type Me } from "../device";
import type { UserRole } from "../types";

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
    <header className="role-heading"><p className="eyebrow">Epson Temp Print</p><h1>Thiết bị này dùng để làm gì?</h1><p>Chọn vai trò để bắt đầu. Tên máy đã được cấp tự động.</p></header>
    <section className="device-summary"><strong>{deviceIcon(me.device.deviceType)} Máy này: {me.device.label}</strong><p>Quản trị viên có thể đổi tên máy này</p></section>
    {automatic && <p className="notice" role="status">Đang mở vai trò đã chọn… <button className="button button-subtle" onClick={() => { setAutomatic(false); setRole(null); }}>Đổi vai trò</button></p>}
    <div className="role-cards" role="radiogroup" aria-label="Vai trò thiết bị">
      <label className={`role-card radio-card${role === "sender" ? " is-selected" : ""}`}><input type="radio" name="role" checked={role === "sender"} onChange={() => { setAutomatic(false); setRole("sender"); }} /><span className="role-icon" aria-hidden="true">↑</span><h2>Máy con</h2><p>Chọn tài liệu và gửi đến máy in đang hoạt động.</p></label>
      <label className={`role-card radio-card${availability !== "available" ? " is-disabled" : ""}${role === "printer" ? " is-selected" : ""}`}><input type="radio" name="role" checked={role === "printer"} disabled={availability !== "available"} onChange={() => { setAutomatic(false); setRole("printer"); }} /><span className="role-icon" aria-hidden="true">▤</span><h2>Máy in</h2><p>{availability === "available" ? "Đã ghép nối. Máy này có thể nhận lệnh in Epson." : reason}</p></label>
    </div>
    <div className="role-actions"><button className="button button-primary" disabled={!role} onClick={() => role && onSelect(role)}>{role === "printer" ? "Đặt làm máy in" : "Vào trang gửi"}</button>{!role && <p>Chọn một vai trò để tiếp tục.</p>}{me.isAdmin && <button className="button button-subtle" onClick={onDevices}>Quản lý thiết bị</button>}</div>
    <p className="role-footnote" title="Mỗi lần mở cửa sổ ẩn danh hoặc xóa cookie là một thiết bị mới. Máy in mất cookie phải ghép nối lại.">ⓘ Cửa sổ ẩn danh hoặc xóa cookie sẽ tạo thiết bị mới. Máy in cần ghép nối lại.</p>
  </main>;
}

