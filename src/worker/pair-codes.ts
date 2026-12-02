export const PAIR_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const encoder = new TextEncoder();

function sampleIndex(maxExclusive: number): number {
  const range = Math.floor(256 / maxExclusive) * maxExclusive;
  const byte = new Uint8Array(1);
  do {
    crypto.getRandomValues(byte);
  } while (byte[0] >= range);
  return byte[0] % maxExclusive;
}

export function generatePairCode(): string {
  for (;;) {
    let code = "";
    for (let index = 0; index < 6; index += 1) code += PAIR_CODE_ALPHABET[sampleIndex(PAIR_CODE_ALPHABET.length)];
    if (/[A-Z]/.test(code) && /[2-9]/.test(code)) return code;
  }
}

export function normalizePairCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.replace(/[\s-]/g, "").toUpperCase();
  return code.length === 6 && [...code].every((character) => PAIR_CODE_ALPHABET.includes(character))
    && /[A-Z]/.test(code) && /[2-9]/.test(code)
    ? code
    : null;
}

export async function hmacHex(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function constantTimeHexEqual(left: string, right: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) return false;
  let difference = 0;
  for (let index = 0; index < 64; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

export function validPairSecret(secret: string | undefined): secret is string {
  return typeof secret === "string" && [...secret].length >= 32;
}
