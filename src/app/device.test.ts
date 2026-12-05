import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText, isTouchAppleDevice, printerAvailability, supportsInlinePdfIframe, takeHostCode, takePairCode } from "./device";

afterEach(() => vi.unstubAllGlobals());

describe("browser device helpers", () => {
  it("removes the pairing fragment synchronously before a network request can run", async () => {
    const replace = vi.fn();
    const location = { pathname: "/in", search: "?view=print", hash: "#pair=A7K9Q2&other=ok" };
    const code = takePairCode(location, { replaceState: replace });
    const network = vi.fn(async () => { expect(replace).toHaveBeenCalledWith(null, "", "/in?view=print#other=ok"); });
    await network();
    expect(code).toBe("A7K9Q2");
  });
  it("extracts and normalizes host codes from query or hash", () => {
    expect(takeHostCode({ search: "?host=a7k-9q2", hash: "" })).toBe("A7K9Q2");
    expect(takeHostCode({ search: "", hash: "#host= k8m4p2 " })).toBe("K8M4P2");
  });
  it("uses a textarea and restores focus when Clipboard API is missing", async () => {
    const area = { value: "", style: {}, setAttribute: vi.fn(), focus: vi.fn(), select: vi.fn(), remove: vi.fn() };
    const previous = { focus: vi.fn() };
    const doc = { createElement: vi.fn(() => area), body: { appendChild: vi.fn() }, activeElement: previous, execCommand: vi.fn(() => true) };
    await copyText("test link", {}, doc as unknown as Document);
    expect(doc.execCommand).toHaveBeenCalledWith("copy");
    expect(area.value).toBe("test link");
    expect(area.remove).toHaveBeenCalled();
    expect(previous.focus).toHaveBeenCalled();
  });
  it("distinguishes unsupported and available host devices", () => {
    expect(printerAvailability({ printerSupported: false })).toBe("unsupported");
    expect(printerAvailability({ printerSupported: true })).toBe("available");
  });
  it("falls back when Clipboard API exists but denies permission", async () => {
    const area = { value: "", style: {}, setAttribute: vi.fn(), focus: vi.fn(), select: vi.fn(), remove: vi.fn() };
    const doc = { createElement: vi.fn(() => area), body: { appendChild: vi.fn() }, activeElement: null, execCommand: vi.fn(() => true) };
    await copyText("test", { clipboard: { writeText: vi.fn(async () => { throw new Error("Permission denied"); }) } }, doc as unknown as Document);
    expect(doc.execCommand).toHaveBeenCalledWith("copy"); expect(area.remove).toHaveBeenCalled();
  });
  it("detects inline PDF support and Apple touch devices across platforms", () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/126.0 Mobile", maxTouchPoints: 5 });
    expect(supportsInlinePdfIframe()).toBe(false);
    expect(isTouchAppleDevice()).toBe(false);

    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15", maxTouchPoints: 5 });
    expect(supportsInlinePdfIframe()).toBe(true);
    expect(isTouchAppleDevice()).toBe(true);

    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0", maxTouchPoints: 0, pdfViewerEnabled: true });
    expect(supportsInlinePdfIframe()).toBe(true);
    expect(isTouchAppleDevice()).toBe(false);
  });
});
