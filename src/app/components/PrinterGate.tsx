import type { ReactNode } from "react";
import { printerAvailability, type Me } from "../device";

export function PrinterGate({ me, children }: { me: Me; children: ReactNode }) {
  const availability = printerAvailability(me);
  if (availability !== "available") {
    return (
      <main className="role-page">
        <h1>Không hỗ trợ máy chủ</h1>
        <p className="notice notice-warning" role="alert">Máy chủ cần mở trên trình duyệt máy tính.</p>
        <a className="button button-outline" href="/">Về chọn vai trò</a>
      </main>
    );
  }
  return children;
}
