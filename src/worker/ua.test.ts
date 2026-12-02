import { describe, expect, it } from "vitest";
import { deviceLabel, parseUserAgent } from "./ua";

const cases = [
  { name: "Chrome Windows", ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36", os: "Windows", browser: "Chrome", type: "desktop", chromium: true },
  { name: "Edge Windows", ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0", os: "Windows", browser: "Edge", type: "desktop", chromium: true },
  { name: "Firefox Windows", ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0", os: "Windows", browser: "Firefox", type: "desktop", chromium: false },
  { name: "Chrome macOS", ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36", os: "macOS", browser: "Chrome", type: "desktop", chromium: true },
  { name: "Edge macOS", ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0", os: "macOS", browser: "Edge", type: "desktop", chromium: true },
  { name: "Firefox macOS", ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:121.0) Gecko/20100101 Firefox/121.0", os: "macOS", browser: "Firefox", type: "desktop", chromium: false },
  { name: "Safari macOS", ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15", os: "macOS", browser: "Safari", type: "desktop", chromium: false },
  { name: "Chrome Android", ua: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36", os: "Android", browser: "Chrome", type: "mobile", chromium: true },
  { name: "Samsung Internet Android", ua: "Mozilla/5.0 (Linux; Android 13; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36", os: "Android", browser: "Samsung Internet", type: "mobile", chromium: true },
  { name: "Firefox Android", ua: "Mozilla/5.0 (Android 14; Mobile; rv:121.0) Gecko/121.0 Firefox/121.0", os: "Android", browser: "Firefox", type: "mobile", chromium: false },
  { name: "Safari iPhone", ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1", os: "iOS", browser: "Safari", type: "mobile", chromium: false },
  { name: "Chrome iPhone", ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.0.0 Mobile/15E148 Safari/604.1", os: "iOS", browser: "Chrome", type: "mobile", chromium: false },
  { name: "Firefox iPhone", ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/121.0 Mobile/15E148 Safari/605.1.15", os: "iOS", browser: "Firefox", type: "mobile", chromium: false },
  { name: "Safari iPad", ua: "Mozilla/5.0 (iPad; CPU OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1", os: "iOS", browser: "Safari", type: "tablet", chromium: false },
  { name: "iPad desktop mode", ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15", touch: 5, os: "iOS", browser: "Safari", type: "tablet", chromium: false },
  { name: "Opera Windows", ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 OPR/106.0.0.0", os: "Windows", browser: "Opera", type: "desktop", chromium: true },
  { name: "Zalo iPhone in-app", ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Zalo/23.11.1", os: "iOS", browser: "Zalo", type: "mobile", chromium: false, inApp: true },
  { name: "Facebook Android in-app", ua: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/444.0]", os: "Android", browser: "Facebook", type: "mobile", chromium: false, inApp: true },
  { name: "ChromeOS", ua: "Mozilla/5.0 (X11; CrOS x86_64 15474.61.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36", os: "ChromeOS", browser: "Chrome", type: "desktop", chromium: true },
  { name: "unknown UA", ua: "", os: null, browser: null, type: "unknown", chromium: false },
  { name: "unrecognized UA", ua: "ExampleClient/1.0", os: null, browser: null, type: "unknown", chromium: false },
];

describe("device detection", () => {
  it.each(cases)("identifies $name", ({ ua, touch = 0, os, browser, type, chromium, inApp = false }) => {
    expect(parseUserAgent({ userAgent: ua, touchPoints: touch })).toEqual({
      os,
      browser,
      device_type: type,
      in_app: inApp,
      chromium,
    });
  });

  it("uses Client Hints before User-Agent and detects mobile hints", () => {
    expect(parseUserAgent({
      platform: '"Windows"',
      mobile: "?1",
      brands: '"Chromium";v="120", "Microsoft Edge";v="120"',
      userAgent: "",
    })).toMatchObject({ os: "Windows", browser: "Edge", device_type: "mobile", chromium: true });
  });

  it("uses a generic label for an unknown device", () => {
    expect(deviceLabel(4, { os: null, browser: null })).toBe("Máy 4 · Thiết bị khác");
  });
  it("prefers explicit Client Hints and never treats iOS Edge as Chromium", () => {
    expect(parseUserAgent({ platform: '"Android"', mobile: "?1", brands: '"Microsoft Edge";v="120"', userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36" })).toMatchObject({ os: "Android", browser: "Edge", device_type: "mobile", chromium: true });
    expect(parseUserAgent({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 EdgiOS/120.0 Mobile Safari/605.1.15" })).toMatchObject({ os: "iOS", browser: "Edge", device_type: "mobile", chromium: false });
  });
});
