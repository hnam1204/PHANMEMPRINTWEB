const encoder = new TextEncoder();

export function newOpaqueToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function newId(): string {
  return crypto.randomUUID();
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function verifySecret(candidate: string, expected: string): Promise<boolean> {
  const [candidateHash, expectedHash] = await Promise.all([hashToken(candidate), hashToken(expected)]);
  let difference = 0;
  for (let index = 0; index < candidateHash.length; index += 1) {
    difference |= candidateHash.charCodeAt(index) ^ expectedHash.charCodeAt(index);
  }
  return difference === 0;
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get("Authorization") ?? "";
  const match = /^Bearer ([a-f0-9]{64})$/i.exec(header);
  return match?.[1] ?? null;
}

export function cookieValue(request: Request, name: string): string | null {
  const cookies = request.headers.get("Cookie") ?? "";
  for (const part of cookies.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    return /^[a-f0-9]{64}$/i.test(value) ? value : null;
  }
  return null;
}

export function sessionCookie(name: string, token: string, request: Request, maxAgeSeconds: number): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  const isDeviceCookie = name === "__Host-etp_dev";
  const path = isDeviceCookie ? "/" : "/api";
  const sameSite = isDeviceCookie ? "Lax" : "Strict";
  const cookieName = name === "etp_dev" || name === "__Host-etp_dev" ? name : name;
  return `${cookieName}=${token}; HttpOnly; SameSite=${sameSite}; Path=${path}; Max-Age=${maxAgeSeconds}${secure}`;
}

export function normalizeHostName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hostName = value.trim();
  if (hostName.length === 0 || Array.from(hostName).length > 64 || /[\u0000-\u001f\u007f]/.test(hostName)) {
    return null;
  }
  return hostName;
}
