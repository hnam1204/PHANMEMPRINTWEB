import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Role } from "./pages/Role";
import { Send } from "./pages/Send";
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

describe("single-page role screens", () => {
  it.each([
    { supported: true, disabled: false, text: "Kết nối máy in, tự sinh mã để máy con nhập và gửi lệnh." },
    { supported: false, disabled: true, text: "Máy chủ cần mở trên trình duyệt máy tính." },
  ])("renders the host card for $text", ({ supported, disabled, text }) => {
    const html = renderToStaticMarkup(createElement(Role, { me: { ...me, printerSupported: supported }, previous: null, onSelect() {} }));
    expect(html).toContain(text);
    expect(html.match(/<input[^>]*>/g)).toHaveLength(2);
    expect((html.match(/<input[^>]*>/g) ?? [])[1].includes('disabled=""')).toBe(disabled);
    expect(html).not.toMatch(/type="(?:text|password)"/);
  });

  it("renders sender as a unified single-page screen without sidebar navigation", () => {
    const html = renderToStaticMarkup(createElement(Send, { hostName: me.device.label, onChangeRole() {} }));
    expect(html).toContain(me.device.label);
    expect(html).toContain("Đổi vai trò");
    expect(html).toContain("Hàng đợi &amp; lệnh in");
    expect(html).not.toContain('href="/queue"');
    expect(html).not.toContain('href="/history"');
    expect(html).not.toContain('href="/settings"');
    expect(html).not.toContain('href="/devices"');
  });
});
