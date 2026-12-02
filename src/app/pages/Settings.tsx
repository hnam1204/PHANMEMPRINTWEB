import { useState } from "react";
import { apiRequest, errorMessage, type UserRole } from "../types";

export function Settings({
  role,
  hostName,
  onHostNameChange,
  onChangeDevice,
}: {
  role: UserRole;
  hostName: string;
  onHostNameChange: (value: string) => void;
  onChangeDevice: () => void;
}) {
  const [value, setValue] = useState(hostName);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    setMessage("");
    try {
      const response = await apiRequest<{ data: { hostName: string } }>("/api/settings/host", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hostName: value }),
      });
      onHostNameChange(response.data.hostName);
      setMessage("Đã cập nhật tên máy.");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="page-content">
      <header className="page-header"><div><p className="eyebrow">Epson Temp Print</p><h1>Cài đặt máy in</h1></div></header>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {message && <p className="notice notice-success" role="status">{message}</p>}
      <form className="panel settings-panel" onSubmit={(event) => void save(event)}>
        <div className="panel-heading"><h2>Thông tin thiết bị</h2></div>
        <p className="settings-description">Tên máy được hiển thị cùng lệnh in để nhận biết thiết bị gửi.</p>
        <div className="field-stack settings-field">
          <label htmlFor="settings-host">Tên máy này</label>
          <input id="settings-host" required maxLength={64} value={value} onChange={(event) => setValue(event.currentTarget.value)} />
        </div>
        <div className="settings-actions">
          <button className="button button-primary" disabled={pending}>{pending ? "Đang lưu…" : "Lưu thay đổi"}</button>
          <button className="button button-subtle" type="button" onClick={onChangeDevice}>Đổi vai trò hoặc thiết bị</button>
        </div>
        <p className="form-footnote">Vai trò hiện tại: {role === "sender" ? "Máy con" : "Máy in"}</p>
      </form>
    </section>
  );
}
