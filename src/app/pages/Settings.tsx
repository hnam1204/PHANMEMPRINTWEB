import type { Me } from "../device";
import type { UserRole } from "../types";
export function Settings({ me, role, onChangeDevice }: { me: Me; role: UserRole; onChangeDevice: () => void }) {
  return <section className="page-content"><header className="page-header"><h1>Cài đặt thiết bị</h1></header><section className="panel settings-panel"><h2>Thông tin thiết bị</h2><p>Máy này: <strong>{me.device.label}</strong></p><p>Quản trị viên có thể đổi tên máy này.</p><p>Vai trò hiện tại: {role === "sender" ? "Máy con" : "Máy in"}</p><div className="settings-actions">{me.isAdmin && <a href="/devices" className="button button-outline">Quản lý thiết bị</a>}<button className="button button-subtle" onClick={onChangeDevice}>Đổi vai trò</button></div></section></section>;
}

