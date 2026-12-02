import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import { authenticatedAccessEmail, requireAdmin, resetAccessCertificateCacheForTests } from "./access";

function base64(value: Uint8Array): string { let result = ""; for (const byte of value) result += String.fromCharCode(byte); return btoa(result).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_"); }
afterEach(() => { vi.unstubAllGlobals(); resetAccessCertificateCacheForTests(); });
describe("production administrator identity", () => {
  it("verifies RS256 signature, issuer, audience, lifetime and email allowlist", async () => {
    const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
    const jwk = { ...await crypto.subtle.exportKey("jwk", pair.publicKey), kid: "test-key" };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ keys: [jwk] })));
    const now = Math.floor(Date.now() / 1000);
    const production = { ...env, ENVIRONMENT: "production" };
    async function request(changes: Record<string, unknown> = {}, tamper = false) {
      const header = base64(new TextEncoder().encode(JSON.stringify({ alg: "RS256", kid: jwk.kid })));
      const payload = base64(new TextEncoder().encode(JSON.stringify({ iss: "https://test.cloudflareaccess.com", aud: "test-access-audience", email: "admin@example.test", exp: now + 60, nbf: now - 1, ...changes })));
      const signature = base64(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${header}.${payload}`))));
      return new Request("https://production.test/api/admin/devices", { headers: { "Cf-Access-Jwt-Assertion": `${header}.${payload}.${tamper ? (signature[0] === "A" ? "B" : "A") + signature.slice(1) : signature}` } });
    }
    expect(await authenticatedAccessEmail(await request(), production, now)).toBe("admin@example.test");
    for (const changes of [{ iss: "https://evil.test" }, { aud: "wrong" }, { exp: now }, { nbf: now + 1 }]) expect(await authenticatedAccessEmail(await request(changes), production, now)).toBeNull();
    const other = await request({ email: "other@example.test" });
    expect(await authenticatedAccessEmail(other, production, now)).toBe("other@example.test");
    const denied = await requireAdmin(other, production);
    expect(denied).toBeInstanceOf(Response); expect((denied as Response).status).toBe(403);
    expect(await authenticatedAccessEmail(await request({}, true), production, now)).toBeNull();
    const forged = new Request("https://production.test/api/admin/devices", { headers: { "X-Dev-Admin-Email": "admin@example.test", "Cf-Access-Authenticated-User-Email": "admin@example.test" } });
    expect(await authenticatedAccessEmail(forged, production, now)).toBeNull();
    expect(await authenticatedAccessEmail(forged, { ...production, ENVIRONMENT: "development" }, now)).toBeNull();
  });
});
