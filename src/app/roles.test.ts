import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Role } from "./pages/Role";
import { Settings } from "./pages/Settings";
import { Devices } from "./pages/Devices";
import type { Me } from "./device";

const me: Me = { device: { id: "fixture", seq: 1, label: "Máy 1 · Windows · Chrome", autoLabel: "Máy 1 · Windows · Chrome", os: "Windows", browser: "Chrome", deviceType: "desktop", printerPaired: false }, isAdmin: false, inApp: false, printerSupported: true };
describe("role and device screens", () => {
  it.each([
    { supported: true, paired: false, disabled: true, text: "Chưa ghép nối." },
    { supported: false, paired: true, disabled: true, text: "Máy in cần Chrome hoặc Edge trên máy tính." },
    { supported: true, paired: true, disabled: false, text: "Đã ghép nối." },
  ])("renders the printer card for $text", ({ supported, paired, disabled, text }) => {
    const html = renderToStaticMarkup(createElement(Role, { me: { ...me, printerSupported: supported, device: { ...me.device, printerPaired: paired } }, previous: null, onSelect() {}, onDevices() {} }));
    expect(html).toContain(text);
    expect(html.match(/<input[^>]*>/g)).toHaveLength(2);
    expect((html.match(/<input[^>]*>/g) ?? [])[1].includes('disabled=""')).toBe(disabled);
    expect(html).not.toMatch(/type="(?:text|password)"/);
  });
  it("makes settings read-only for both administrators and senders", () => {
    for (const isAdmin of [true, false]) {
      const html = renderToStaticMarkup(createElement(Settings, { me: { ...me, isAdmin }, role: "sender", onChangeDevice() {} }));
      expect(html).not.toContain("<input"); expect(html).toContain(me.device.label);
      expect(html.includes('href="/devices"')).toBe(isAdmin);
    }
  });
  it("denies the device management page before rendering admin controls", () => {
    const html = renderToStaticMarkup(createElement(Devices, { me, reloadMe: async () => {} }));
    expect(html).toContain("Không có quyền"); expect(html).not.toContain("<input"); expect(html).not.toContain("Tạo mã ghép máy in");
  });
});
