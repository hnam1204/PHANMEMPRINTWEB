import type { ReactNode, MouseEvent } from "react";
import type { UserRole } from "../types";

const navItems = [
  { href: "/gui", label: "Gửi tài liệu", roles: ["sender"] },
  { href: "/queue", label: "Hàng đợi", roles: ["sender", "printer"] },
  { href: "/history", label: "Lịch sử", roles: ["sender", "printer"] },
  { href: "/settings", label: "Cài đặt thiết bị", roles: ["sender", "printer"] },
];

export function Layout({
  role,
  isAdmin,
  hostName,
  activePath,
  onNavigate,
  children,
}: {
  role: UserRole;
  isAdmin: boolean;
  hostName: string;
  activePath: string;
  onNavigate: (path: string) => void;
  children: ReactNode;
}) {
  function follow(event: MouseEvent<HTMLAnchorElement>, href: string) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(href);
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="/gui" onClick={(event) => follow(event, "/gui")}>
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M7 8V4h10v4M6 17H4.5A1.5 1.5 0 0 1 3 15.5v-5A1.5 1.5 0 0 1 4.5 9h15a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5H18" /><rect x="7" y="13.5" width="10" height="6.5" rx="1" /></svg>
          </span>
          <span>Epson Temp Print</span>
        </a>
        <nav aria-label="Điều hướng chính">
          {navItems.filter((item) => item.roles.includes(role)).map((item) => (
            <a
              key={item.href}
              className={`nav-link${activePath === item.href ? " is-active" : ""}`}
              href={item.href}
              aria-current={activePath === item.href ? "page" : undefined}
              onClick={(event) => follow(event, item.href)}
            >
              {item.label}
            </a>
          ))}
          {role === "printer" && <a className="nav-link" href="/in">Màn hình máy in</a>}
          {isAdmin && <a className={`nav-link${activePath === "/devices" ? " is-active" : ""}`} href="/devices" onClick={(event) => follow(event, "/devices")}>Thiết bị</a>}
        </nav>
        <div className="sidebar-host">
          <span className="sidebar-host-label">Thiết bị hiện tại</span>
          <strong>{hostName}</strong>
        </div>
      </aside>
      <main className="workspace">{children}</main>
    </div>
  );
}
