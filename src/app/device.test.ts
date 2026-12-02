import { describe, expect, it, vi } from "vitest";
import { copyText, takePairCode, printerAvailability } from "./device";

describe("browser device helpers", () => {
  it("removes the pairing fragment synchronously before a network request can run", async () => {
    const replace = vi.fn();
    const location = { pathname: "/in", search: "?view=print", hash: "#pair=A7K9Q2&other=ok" };
    const code = takePairCode(location, { replaceState: replace });
    const network = vi.fn(async () => { expect(replace).toHaveBeenCalledWith(null, "", "/in?view=print#other=ok"); });
    await network();
    expect(code).toBe("A7K9Q2");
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
  it("distinguishes unsupported, unpaired and available printers", () => {
    expect(printerAvailability({ printerSupported: false, device: { printerPaired: true } })).toBe("unsupported");
    expect(printerAvailability({ printerSupported: true, device: { printerPaired: false } })).toBe("unpaired");
    expect(printerAvailability({ printerSupported: true, device: { printerPaired: true } })).toBe("available");
  });
  it("falls back when Clipboard API exists but denies permission", async () => {
    const area = { value: "", style: {}, setAttribute: vi.fn(), focus: vi.fn(), select: vi.fn(), remove: vi.fn() };
    const doc = { createElement: vi.fn(() => area), body: { appendChild: vi.fn() }, activeElement: null, execCommand: vi.fn(() => true) };
    await copyText("test", { clipboard: { writeText: vi.fn(async () => { throw new Error("Permission denied"); }) } }, doc as unknown as Document);
    expect(doc.execCommand).toHaveBeenCalledWith("copy"); expect(area.remove).toHaveBeenCalled();
  });
});
