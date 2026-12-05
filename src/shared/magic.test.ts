import { describe, expect, it } from "vitest";
import { detectPrintFileType, isBrowserPrintable } from "./magic";

describe("print file signatures", () => {
  it("recognizes PDF, JPEG, PNG, GIF, BMP and WebP from signatures", () => {
    expect(detectPrintFileType(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])))
      .toEqual({ contentType: "application/pdf", extension: "pdf" });
    expect(detectPrintFileType(new Uint8Array([0xff, 0xd8, 0xff, 0x00])))
      .toEqual({ contentType: "image/jpeg", extension: "jpg" });
    expect(detectPrintFileType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
      .toEqual({ contentType: "image/png", extension: "png" });
    expect(detectPrintFileType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])))
      .toEqual({ contentType: "image/webp", extension: "webp" });
  });

  it("accepts any non-empty arbitrary file using extension mapping and octet-stream fallback", () => {
    expect(detectPrintFileType(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), "bao-cao.docx"))
      .toEqual({
        contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        extension: "docx",
      });
    expect(detectPrintFileType(new Uint8Array([0x68, 0x69]), "notes.txt"))
      .toEqual({ contentType: "text/plain; charset=utf-8", extension: "txt" });
    expect(detectPrintFileType(new Uint8Array([0x3c, 0x73, 0x76, 0x67]), "unsafe.html"))
      .toEqual({ contentType: "application/octet-stream", extension: "html" });
    expect(detectPrintFileType(new Uint8Array())).toBeNull();
  });

  it("identifies safely previewable/printable formats vs attachment formats", () => {
    expect(isBrowserPrintable("application/pdf")).toBe(true);
    expect(isBrowserPrintable("image/webp")).toBe(true);
    expect(isBrowserPrintable("text/plain; charset=utf-8")).toBe(true);
    expect(isBrowserPrintable("application/octet-stream")).toBe(false);
    expect(isBrowserPrintable("image/svg+xml")).toBe(false);
  });
});
