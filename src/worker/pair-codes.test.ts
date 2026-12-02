import { describe, expect, it } from "vitest";
import {
  constantTimeHexEqual,
  generatePairCode,
  hmacHex,
  normalizePairCode,
  PAIR_CODE_ALPHABET,
  validPairSecret,
} from "./pair-codes";

describe("pairing code primitives", () => {
  it("generates 10,000 six-character codes with an unbiased alphabet and both character classes", () => {
    const counts = new Map<string, number>();
    for (let index = 0; index < 10_000; index += 1) {
      const code = generatePairCode();
      expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
      expect(code).toMatch(/[A-Z]/);
      expect(code).toMatch(/[2-9]/);
      for (const character of code) counts.set(character, (counts.get(character) ?? 0) + 1);
    }
    expect(counts.size).toBe(PAIR_CODE_ALPHABET.length);
    const letters = [...counts].filter(([character]) => /[A-Z]/.test(character)).map(([, count]) => count);
    const digits = [...counts].filter(([character]) => /[2-9]/.test(character)).map(([, count]) => count);
    expect(Math.max(...letters) - Math.min(...letters)).toBeLessThan(550);
    expect(Math.max(...digits) - Math.min(...digits)).toBeLessThan(550);
  });

  it("normalizes case, spaces, and hyphens without accepting ambiguous or invalid characters", () => {
    expect(normalizePairCode(" a7k - 9q2 ")).toBe("A7K9Q2");
    expect(normalizePairCode("AAAAAA")).toBeNull();
    expect(normalizePairCode("000000")).toBeNull();
    expect(normalizePairCode("123456")).toBeNull();
    expect(normalizePairCode("A7K9Q")).toBeNull();
  });

  it("creates HMAC-SHA-256 hex and compares fixed-length hashes", async () => {
    const first = await hmacHex("a sufficiently long test secret 123456", "A7K9Q2");
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(constantTimeHexEqual(first, first)).toBe(true);
    expect(constantTimeHexEqual(first, "0".repeat(64))).toBe(false);
    expect(constantTimeHexEqual("short", "short")).toBe(false);
  });

  it("requires 32 characters for the pairing secret", () => {
    expect(validPairSecret("12345678901234567890123456789012")).toBe(true);
    expect(validPairSecret("short")).toBe(false);
    expect(validPairSecret(undefined)).toBe(false);
  });
});
