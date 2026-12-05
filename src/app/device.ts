export interface Device {
  id: string; seq: number; label: string; autoLabel: string;
  os: string | null; browser: string | null;
  deviceType: "desktop" | "mobile" | "tablet" | "unknown";
  printerPaired: boolean;
}
export interface Me { device: Device; isAdmin: boolean; inApp: boolean; printerSupported: boolean }

export function takePairCode(location: Pick<Location, "pathname" | "search" | "hash">, history: Pick<History, "replaceState">): string | null {
  const hash = new URLSearchParams(location.hash.slice(1));
  const code = hash.get("pair");
  if (hash.has("pair")) {
    hash.delete("pair");
    const rest = hash.toString();
    history.replaceState(null, "", `${location.pathname}${location.search}${rest ? `#${rest}` : ""}`);
  }
  return code;
}

export function takeHostCode(location: Pick<Location, "search" | "hash">): string {
  const query = new URLSearchParams(location.search);
  const hash = new URLSearchParams(location.hash.slice(1));
  const raw = query.get("host") ?? hash.get("host") ?? "";
  return raw.replace(/[\s-]/g, "").toUpperCase().slice(0, 6);
}

export function printerAvailability(me: { printerSupported: boolean }): "unsupported" | "available" {
  return !me.printerSupported ? "unsupported" : "available";
}

export async function copyText(text: string, nav: { clipboard?: Pick<Clipboard, "writeText"> } = navigator, doc: Document = document): Promise<void> {
  if (nav.clipboard) {
    try { await nav.clipboard.writeText(text); return; } catch { /* Permission may be denied; try a selection. */ }
  }
  const previous = doc.activeElement as HTMLElement | null;
  const area = doc.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  doc.body.appendChild(area);
  try {
    area.focus(); area.select();
    if (!doc.execCommand("copy")) throw new Error("Không thể sao chép. Hãy sao chép liên kết trên thanh địa chỉ.");
  } finally { area.remove(); previous?.focus(); }
}

export function randomId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}
// Fresh for each page instance, including duplicated tabs.
export const printerSessionId = randomId();
export function deviceIcon(type: Device["deviceType"]): string {
  return type === "mobile" ? "▯" : type === "tablet" ? "▣" : "▤";
}

export function supportsInlinePdfIframe(): boolean {
  if (typeof navigator === "undefined") return true;
  if (/Android/i.test(navigator.userAgent)) return false;
  if ("pdfViewerEnabled" in navigator && navigator.pdfViewerEnabled === false) return false;
  return true;
}

export function isTouchAppleDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}
