export type DeviceType = "desktop" | "mobile" | "tablet" | "unknown";

export interface DeviceInfo {
  os: string | null;
  browser: string | null;
  device_type: DeviceType;
  in_app: boolean;
  chromium: boolean;
}

export interface UserAgentHeaders {
  platform?: string | null;
  mobile?: string | null;
  brands?: string | null;
  userAgent?: string | null;
  touchPoints?: number;
}

function unquote(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/^"|"$/g, "");
}

function detectOs(platform: string, ua: string, touchPoints: number): string | null {
  if (platform) {
    const hinted = detectOs("", platform, touchPoints);
    if (hinted) return hinted;
  }
  const value = `${platform} ${ua}`.toLowerCase();
  if (/iphone|ipad|ipod/.test(value) || /\bios\b/.test(platform.toLowerCase()) || (/macintosh/.test(value) && touchPoints > 1)) return "iOS";
  if (/android/.test(value)) return "Android";
  if (/windows/.test(value)) return "Windows";
  if (/macintosh|mac os|macos|\bmac\b/.test(value)) return "macOS";
  if (/cros\b|chrome os/.test(value)) return "ChromeOS";
  if (/linux|x11/.test(value)) return "Linux";
  return null;
}

function brandList(value: string): string[] {
  return value.match(/"([^"]+)"\s*;\s*v="[^"]*"/g)?.map((entry) => entry.slice(1, entry.indexOf('"', 1))) ?? [];
}

function detectBrowser(ua: string, brands: string): { name: string | null; chromium: boolean } {
  const brandNames = brandList(brands).join(" ").toLowerCase();
  if (/zalo\//i.test(ua)) return { name: "Zalo", chromium: false };
  if (/fban|fbav|fb_iab/i.test(ua)) return { name: "Facebook", chromium: false };
  if (/instagram/i.test(ua)) return { name: "Instagram", chromium: false };
  if (/messenger/i.test(ua)) return { name: "Messenger", chromium: false };
  if (brandNames.includes("microsoft edge")) return { name: "Edge", chromium: true };
  if (brandNames.includes("google chrome")) return { name: "Chrome", chromium: true };
  if (/edg(?:e|ios|a)?\//i.test(ua) || brandNames.includes("microsoft edge")) return { name: "Edge", chromium: true };
  if (/opr\//i.test(ua) || /opera/i.test(brandNames)) return { name: "Opera", chromium: true };
  if (/samsungbrowser\//i.test(ua)) return { name: "Samsung Internet", chromium: true };
  if (/coc_coc_browser/i.test(ua)) return { name: "Cốc Cốc", chromium: true };
  if (/fxios\//i.test(ua) || /firefox/i.test(brandNames)) return { name: "Firefox", chromium: false };
  if (/firefox\//i.test(ua)) return { name: "Firefox", chromium: false };
  if (/crios\//i.test(ua)) return { name: "Chrome", chromium: false };
  if (/chrome\//i.test(ua) || /google chrome/i.test(brandNames)) return { name: "Chrome", chromium: true };
  if (/safari\//i.test(ua) || /safari/i.test(brandNames)) return { name: "Safari", chromium: false };
  if (!ua && /microsoft edge/i.test(brandNames)) return { name: "Edge", chromium: true };
  if (!ua && /google chrome/i.test(brandNames)) return { name: "Chrome", chromium: true };
  if (!ua && /chromium/i.test(brandNames)) return { name: "Chromium", chromium: true };
  return { name: null, chromium: false };
}

function isInApp(ua: string): boolean {
  return /zalo\/|fban|fbav|fb_iab|instagram|messenger|line\/|micromessenger/i.test(ua);
}

export function parseUserAgent(headers: UserAgentHeaders = {}): DeviceInfo {
  const ua = typeof headers.userAgent === "string" ? headers.userAgent : "";
  const platform = unquote(typeof headers.platform === "string" ? headers.platform : "");
  const brands = typeof headers.brands === "string" ? headers.brands : "";
  const touchPoints = Number.isFinite(headers.touchPoints) ? Math.max(0, Number(headers.touchPoints)) : 0;
  const os = detectOs(platform, ua, touchPoints);
  const { name: browser, chromium } = detectBrowser(ua, brands);
  const lower = ua.toLowerCase();
  const mobileHint = unquote(headers.mobile);

  let device_type: DeviceType = "unknown";
  if (/ipad|tablet/.test(lower) || (/macintosh/.test(lower) && touchPoints > 1)) {
    device_type = "tablet";
  } else if (mobileHint === "?1" || /iphone|ipod|windows phone|mobile/.test(lower)) {
    device_type = "mobile";
  } else if (/android/.test(lower) && !/mobile/.test(lower)) {
    device_type = "tablet";
  } else if (os && browser) {
    device_type = "desktop";
  }

  return {
    os,
    browser,
    device_type,
    in_app: isInApp(ua),
    chromium: os !== "iOS" && chromium,
  };
}

export function deviceLabel(seq: number, device: Pick<DeviceInfo, "os" | "browser">): string {
  if (!device.os && !device.browser) return `Máy ${seq} · Thiết bị khác`;
  return `Máy ${seq} · ${device.os ?? "Thiết bị khác"} · ${device.browser ?? "Trình duyệt khác"}`;
}
