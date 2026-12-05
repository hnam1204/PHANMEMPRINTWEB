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

/** Generate and persist a new 6-char host code when guard matches (retries only on unique collision). */
export async function updateRotatingHostCode(
  db: D1Database,
  hostId: string,
  guard: { kind: "token"; tokenHash: string } | { kind: "code"; expectedCode: string },
): Promise<string | null> {
  const sql = guard.kind === "token"
    ? "UPDATE printer_hosts SET code = ? WHERE id = ? AND token_hash = ? RETURNING code"
    : "UPDATE printer_hosts SET code = ? WHERE id = ? AND code = ? RETURNING code";
  const guardValue = guard.kind === "token" ? guard.tokenHash : guard.expectedCode;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = generatePairCode();
    try {
      const updated = await db.prepare(sql).bind(code, hostId, guardValue).first<{ code: string }>();
      return updated?.code ?? null;
    } catch {
      // Retry on 6-character code uniqueness collision.
    }
  }
  return null;
}
