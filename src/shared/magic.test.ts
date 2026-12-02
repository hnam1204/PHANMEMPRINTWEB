import { describe, expect, it } from "vitest";
import { detectPrintFileType } from "./magic";

describe("print file signatures", () => {
  it("recognizes PDF from its signature", () => {
    expect(detectPrintFileType(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])))
      .toEqual({ contentType: "application/pdf", extension: "pdf" });
  });

  it("recognizes JPEG and PNG signatures", () => {
    expect(detectPrintFileType(new Uint8Array([0xff, 0xd8, 0xff, 0x00])))
      .toEqual({ contentType: "image/jpeg", extension: "jpg" });
    expect(detectPrintFileType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
      .toEqual({ contentType: "image/png", extension: "png" });
  });

  it("rejects unknown and truncated signatures", () => {
    expect(detectPrintFileType(new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toBeNull();
    expect(detectPrintFileType(new Uint8Array([0x00, 0x01, 0x02]))).toBeNull();
  });
});
