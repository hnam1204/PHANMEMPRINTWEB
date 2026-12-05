import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Role } from "./pages/Role";
import { Settings } from "./pages/Settings";
import type { Me } from "./device";

const me: Me = {
  device: {
    id: "fixture",
    seq: 1,
    label: "Máy 1 · Windows · Chrome",
    autoLabel: "Máy 1 · Windows · Chrome",
    os: "Windows",
    browser: "Chrome",
    deviceType: "desktop",
    printerPaired: false,
  },
  isAdmin: false,
  inApp: false,
  printerSupported: true,
};

describe("role and settings screens", () => {
  it.each([
    { supported: true, disabled: false, text: "Kết nối máy in Epson" },
    { supported: false, disabled: true, text: "Máy chủ cần mở trên trình duyệt máy tính." },
  ])("renders the host card for $text", ({ supported, disabled, text }) => {
    const html = renderToStaticMarkup(createElement(Role, { me: { ...me, printerSupported: supported }, previous: null, onSelect() {} }));
    expect(html).toContain(text);
    expect(html.match(/<input[^>]*>/g)).toHaveLength(2);
    expect((html.match(/<input[^>]*>/g) ?? [])[1].includes('disabled=""')).toBe(disabled);
    expect(html).not.toMatch(/type="(?:text|password)"/);
  });

  it("renders settings read-only without admin links", () => {
    const html = renderToStaticMarkup(createElement(Settings, { me, role: "sender", onChangeDevice() {} }));
    expect(html).not.toContain("<input");
    expect(html).toContain(me.device.label);
    expect(html).not.toContain('href="/devices"');
  });
});
