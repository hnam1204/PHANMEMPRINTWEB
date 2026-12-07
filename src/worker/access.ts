import { errorResponse } from "./http";
import type { Env } from "./types";

interface AccessCertificateSet {
  keys?: JsonWebKey[];
}

interface AccessClaims {
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  email?: string;
  iss?: string;
}

interface CachedCertificates {
  endpoint: string;
  expiresAt: number;
  keys: JsonWebKey[];
}

let certificateCache: CachedCertificates | null = null;

function certificateEndpoint(teamDomain: string): string | null {
  try {
    const origin = new URL(teamDomain.includes("://") ? teamDomain : `https://${teamDomain}`);
    if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) return null;
    return `${origin.origin}/cdn-cgi/access/certs`;
  } catch {
    return null;
  }
}

function decodeBase64Url(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const base64 = input.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(input.length / 4) * 4, "=");
  try {
    const binary = atob(base64);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

async function getAccessKeys(endpoint: string, now: number): Promise<JsonWebKey[]> {
  if (certificateCache?.endpoint === endpoint && certificateCache.expiresAt > now) return certificateCache.keys;
  const response = await fetch(endpoint, { headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(3000) });
  if (!response.ok) throw new Error("Access signing keys are unavailable.");
  const body: unknown = await response.json();
  if (typeof body !== "object" || body === null || !Array.isArray((body as AccessCertificateSet).keys)) {
    throw new Error("Access signing keys response is invalid.");
  }
  const keys = (body as AccessCertificateSet).keys ?? [];
  if (!keys.length || keys.some((key) => key.kty !== "RSA" || typeof key.n !== "string" || typeof key.e !== "string")) {
    throw new Error("Access signing key set is invalid.");
  }
  certificateCache = { endpoint, keys, expiresAt: now + 5 * 60 };
  return keys;
}

function normalizeEmail(email: string | undefined): string | null {
  if (typeof email !== "string") return null;
  const normalized = email.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) ? normalized : null;
}

export function isAccessConfigured(env: Env): boolean {
  return Boolean(env.ADMIN_EMAILS?.trim() || env.CF_ACCESS_TEAM_DOMAIN?.trim() || env.CF_ACCESS_AUD?.trim());
}

export function isAdminEmail(env: Env, email: string | null): boolean {
  if (!email) return false;
  const normalized = normalizeEmail(email);
  if (!normalized) return false;
  const allowedEmails = (env.ADMIN_EMAILS ?? "").split(",").map((value) => normalizeEmail(value)).filter((value): value is string => value !== null);
  return allowedEmails.includes(normalized);
}

export async function authenticatedAccessEmail(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<string | null> {
  if (env.ENVIRONMENT === "development" && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(request.url).hostname)) {
    const localEmail = normalizeEmail(request.headers.get("X-Dev-Admin-Email") ?? undefined);
    return isAdminEmail(env, localEmail) ? localEmail : null;
  }
  const assertion = request.headers.get("Cf-Access-Jwt-Assertion") ?? "";
  const pieces = assertion.split(".");
  if (pieces.length !== 3) return null;
  const headerBytes = decodeBase64Url(pieces[0]);
  const claimsBytes = decodeBase64Url(pieces[1]);
  const signature = decodeBase64Url(pieces[2]);
  if (!headerBytes || !claimsBytes || !signature) return null;

  let header: { alg?: string; kid?: string };
  let claims: AccessClaims;
  try {
    header = JSON.parse(new TextDecoder().decode(headerBytes));
    claims = JSON.parse(new TextDecoder().decode(claimsBytes));
  } catch {
    return null;
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string") return null;
  const audience = Array.isArray(claims.aud) ? claims.aud : typeof claims.aud === "string" ? [claims.aud] : [];
  if (!env.CF_ACCESS_AUD || !audience.includes(env.CF_ACCESS_AUD)) return null;
  if (typeof claims.exp !== "number" || claims.exp <= now || typeof claims.nbf === "number" && claims.nbf > now) return null;
  const email = normalizeEmail(claims.email);
  if (!email) return null;
  const endpoint = env.CF_ACCESS_TEAM_DOMAIN ? certificateEndpoint(env.CF_ACCESS_TEAM_DOMAIN) : null;
  if (!endpoint) return null;
  if (claims.iss !== new URL(endpoint).origin) return null;
  try {
    const keys = await getAccessKeys(endpoint, now);
    const jwk = keys.find((key) => (key as JsonWebKey & { kid?: string }).kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const signedBytes = new TextEncoder().encode(`${pieces[0]}.${pieces[1]}`);
    const signatureBytes = new Uint8Array(signature.byteLength);
    signatureBytes.set(signature);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signatureBytes.buffer, signedBytes);
    return valid ? email : null;
  } catch {
    return null;
  }
}

export async function requireAdmin(request: Request, env: Env): Promise<string | Response> {
  if (!isAccessConfigured(env)) {
    return errorResponse("FORBIDDEN", "Bạn không có quyền quản trị thiết bị.", 403);
  }
  const email = await authenticatedAccessEmail(request, env);
  if (email && isAdminEmail(env, email)) return email;
  return errorResponse("FORBIDDEN", "Bạn không có quyền quản trị thiết bị.", 403);
}

export function resetAccessCertificateCacheForTests(): void {
  certificateCache = null;
}
