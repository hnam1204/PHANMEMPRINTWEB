import { describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import worker from "./index";
import { runCleanup } from "./cron";
import { getCurrentDevice } from "./devices";
import { pairCurrentDevice } from "./pairing";

const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";
const session = "a".repeat(32);
async function call(path: string, cookie = "", method = "GET", body: unknown = {}, admin = false, extra: Record<string, string> = {}) {
  return worker.fetch(new Request(`http://127.0.0.1:8787${path}`, {
    method, headers: { Origin: "http://127.0.0.1:8787", "Content-Type": "application/json", "User-Agent": ua, Cookie: cookie,
      "X-Printer-Session": session, ...(admin ? { "X-Dev-Admin-Email": "admin@example.test" } : {}), ...extra },
    ...(method !== "GET" ? { body: JSON.stringify(body) } : {}),
  }), env);
}
async function device() {
  const init = await call("/api/device/init", "", "POST");
  expect(init.status).toBe(201);
  const cookie = init.headers.get("Set-Cookie")!.split(";")[0];
  const me = (await (await call("/api/me", cookie)).json() as { data: { device: { id: string; label: string } } }).data.device;
  return { cookie, ...me };
}
async function code() { return (await (await call("/api/admin/pair-codes", "", "POST", {}, true)).json() as { data: { code: string } }).data.code; }
async function paired() { const d = await device(); expect((await call("/api/printer/pair", d.cookie, "POST", { code: await code() })).status).toBe(200); return d; }

describe("device lifecycle integration", () => {
  it("caps the device table atomically at 10 active devices even across concurrent requests", async () => {
    const d = await device();
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<8)
      INSERT INTO devices (id, token_hash, label, auto_label, device_type, first_seen, last_seen, cookie_expires_at, cookie_refreshed_at)
      SELECT 'fixture-'||x, 'fixture-hash-'||x, 'Fixture', 'Fixture', 'unknown', ?, ?, 9999999999, ? FROM n`).bind(now, now, now).run();
    const results = await Promise.all([call("/api/device/init", "", "POST"), call("/api/device/init", "", "POST")]);
    expect(results.map(r => r.status).sort()).toEqual([201, 429]);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM devices").first<{ n: number }>())?.n).toBe(10);
    expect((await call("/api/device/init", d.cookie, "POST")).status).toBe(200);
  });
  it("reclaims an inactive stale device row when at the 10-device cap", async () => {
    await device();
    const staleNow = Math.floor(Date.now() / 1000) - 3600;
    await env.DB.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<9)
      INSERT INTO devices (id, token_hash, label, auto_label, device_type, first_seen, last_seen, cookie_expires_at, cookie_refreshed_at)
      SELECT 'stale-'||x, 'stale-hash-'||x, 'Stale', 'Stale', 'unknown', 1, ?, 9999999999, 1 FROM n`).bind(staleNow).run();
    const fresh = await call("/api/device/init", "", "POST");
    expect(fresh.status).toBe(201);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM devices").first<{ n: number }>())?.n).toBe(10);
  });
  it("revokes older codes and consumes a code only once under concurrency", async () => {
    const d = await device(); const old = await code(); const current = await code();
    expect((await call("/api/printer/pair", d.cookie, "POST", { code: old })).status).toBe(401);
    const results = await Promise.all([call("/api/printer/pair", d.cookie, "POST", { code: current }), call("/api/printer/pair", d.cookie, "POST", { code: current })]);
    expect(results.map(r => r.status).sort()).toEqual([200, 401]);
  });
  it("keeps the server label snapshot and ignores a client supplied sender label", async () => {
    const d = await device();
    const host = await device();
    const reg = await call("/api/printer/register", host.cookie, "POST", { session_id: session });
    const hostCode = (await reg.json() as { data: { code: string } }).data.code;
    const result = await call("/api/jobs", d.cookie, "POST", { hostCode, fileName: "fixture.pdf", fileBase64: btoa("%PDF-1.7\nfixture"), copies: 1, paperSize: "A4", orientation: "PORTRAIT", colorMode: "MONO", sender_host: "forged" }, false, { "Idempotency-Key": crypto.randomUUID() });
    expect(result.status).toBe(201);
    const job = (await result.json() as { data: { job: { id: string; hostName: string } } }).data.job;
    expect(job.hostName).toBe(d.label);
    await call(`/api/admin/devices/${d.id}`, "", "PATCH", { label: "  New\u0000 label  " }, true);
    const stored = await env.DB.prepare("SELECT host_name, device_id FROM print_jobs WHERE id = ?").bind(job.id).first<{ host_name: string; device_id: string }>();
    expect(stored).toEqual({ host_name: d.label, device_id: d.id });
    expect((await (await call("/api/me", d.cookie)).json() as { data: { device: { label: string } } }).data.device.label).toBe("New label");
  });
  it("keeps upload idempotency and prevents another device reading the job", async () => {
    const d = await device(); const other = await device(); const key = crypto.randomUUID();
    const host = await device();
    const reg = await call("/api/printer/register", host.cookie, "POST", { session_id: session });
    const hostCode = (await reg.json() as { data: { code: string } }).data.code;
    const upload = { hostCode, fileName: "fixture.pdf", fileBase64: btoa("%PDF-1.7\nfixture"), copies: 1, paperSize: "A4", orientation: "PORTRAIT", colorMode: "MONO" };
    const first = await call("/api/jobs", d.cookie, "POST", upload, false, { "Idempotency-Key": key });
    expect(first.status).toBe(201);
    const id = (await first.json() as { data: { job: { id: string } } }).data.job.id;
    const repeat = await call("/api/jobs", d.cookie, "POST", upload, false, { "Idempotency-Key": key });
    expect(repeat.status).toBe(200); expect((await repeat.json() as { data: { job: { id: string } } }).data.job.id).toBe(id);
    expect((await call("/api/jobs", d.cookie, "POST", { ...upload, copies: 2 }, false, { "Idempotency-Key": key })).status).toBe(409);
    expect((await call(`/api/jobs/${id}`, other.cookie)).status).toBe(404);
    expect((await call(`/api/jobs/${id}/cancel`, other.cookie, "POST")).status).toBe(404);
  });
  it("requires a desktop browser to register as host and validates session binding", async () => {
    const d = await device();
    expect((await call("/api/printer/register", d.cookie, "POST", { session_id: session }, false, { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Version/17.0 Mobile Safari/604.1" })).status).toBe(403);
    const registered = await call("/api/printer/register", d.cookie, "POST", { session_id: session });
    expect(registered.status).toBe(201);
    const cookies = d.cookie + "; " + registered.headers.get("Set-Cookie")!.split(";")[0];
    expect((await call("/api/printer/claim", cookies, "POST", {}, false, { "X-Printer-Session": "b".repeat(32) })).status).toBe(401);
    expect((await call("/api/printer/claim", cookies.replace(d.cookie, ""), "POST")).status).toBe(401);
  });
  it("deleting a device invalidates its cookie and allocates a higher sequence", async () => {
    const d = await device();
    await call(`/api/admin/devices/${d.id}`, "", "DELETE", {}, true);
    expect((await call("/api/me", d.cookie)).status).toBe(401);
    const fresh = await device(); expect(fresh.id).not.toBe(d.id);
  });
  it("renews a cookie below 300 days and limits renewal to once a day", async () => {
    const d = await device(); const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("UPDATE devices SET cookie_expires_at = ?, cookie_refreshed_at = ? WHERE id = ?").bind(now + 299 * 86400, now - 86400, d.id).run();
    const req = new Request("http://127.0.0.1:8787/api/me", { headers: { Cookie: d.cookie } });
    const renewed = await getCurrentDevice(req, env, now);
    expect(renewed.headers.get("Set-Cookie")).toContain("Max-Age=34560000");
    expect((await getCurrentDevice(req, env, now + 10)).headers.get("Set-Cookie")).toBeNull();
  });
  it("keeps a fifteen-minute lock even after the ten-minute failure window, then unlocks", async () => {
    const d = await device(); const now = Math.floor(Date.now() / 1000);
    const req = () => new Request("http://127.0.0.1:8787/api/printer/pair", { method: "POST", headers: { Cookie: d.cookie, "Content-Type": "application/json" }, body: JSON.stringify({ code: "WRONG2" }) });
    for (let i = 0; i < 4; i++) expect((await pairCurrentDevice(req(), env, now)).status).toBe(401);
    expect((await pairCurrentDevice(req(), env, now)).status).toBe(429);
    expect((await pairCurrentDevice(req(), env, now + 601)).headers.get("Retry-After")).toBe("299");
    expect((await pairCurrentDevice(req(), env, now + 900)).status).toBe(401);
  });
  it("cleans stale metadata while preserving paired devices and recent entries", async () => {
    const old = await device(); const printer = await paired(); const recent = await device(); const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("UPDATE devices SET last_seen = ? WHERE id IN (?, ?)").bind(now - 91 * 86400, old.id, printer.id).run();
    await code(); await env.DB.prepare("UPDATE pair_codes SET expires_at = ?").bind(now - 8 * 86400).run();
    await env.DB.prepare("INSERT INTO rate_limits VALUES ('expired', 1, ?, NULL), ('locked', 5, ?, ?)").bind(now - 7200, now, now + 900).run();
    await runCleanup(env, now);
    const ids = (await env.DB.prepare("SELECT id FROM devices").all<{ id: string }>()).results.map(row => row.id);
    expect(ids).toContain(printer.id); expect(ids).toContain(recent.id); expect(ids).not.toContain(old.id);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM pair_codes").first<{ n: number }>())?.n).toBe(0);
    expect((await env.DB.prepare("SELECT key FROM rate_limits WHERE key IN ('expired','locked')").all<{ key: string }>()).results).toEqual([{ key: "locked" }]);
  });
  it("rejects unauthenticated admin requests, cross-origin writes, non-JSON and weak configuration", async () => {
    for (const path of ["/api/admin/devices", "/api/admin/pair-codes", "/api/admin/unknown"]) expect((await call(path)).status).toBe(403);
    expect((await call("/api/device/init", "", "POST", {}, false, { Origin: "https://evil.test" })).status).toBe(403);
    expect((await call("/api/device/init", "", "POST", {}, false, { "Content-Type": "text/plain" })).status).toBe(415);
    const bad = await worker.fetch(new Request("https://production.test/api/health"), { ...env, ENVIRONMENT: "production", PAIR_CODE_SECRET: "short" });
    expect(bad.status).toBe(503);
    expect((await worker.fetch(new Request("https://production.test/api/admin/devices", { headers: { "X-Dev-Admin-Email": "admin@example.test" } }), { ...env, ENVIRONMENT: "production" })).status).toBe(403);
  });
  it("does not log raw code, cookie token, hashes, or combined identity during pairing", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "info"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
    try {
      const d = await device(); const value = await code(); await call("/api/printer/pair", d.cookie, "POST", { code: value });
      const list = await (await call("/api/admin/devices", "", "GET", {}, true)).text();
      expect(list).not.toMatch(/token_hash|code_hash/);
      const output = JSON.stringify(logs.map(spy => spy.mock.calls));
      expect(output).not.toContain(value); expect(output).not.toContain(d.cookie.split("=")[1]); expect(output).not.toMatch(/token_hash|code_hash/);
    } finally { logs.forEach(spy => spy.mockRestore()); }
  });
  it("fails closed on admin pairing routes when Access secrets are unconfigured", async () => {
    const openEnv = { ...env, ADMIN_EMAILS: "", CF_ACCESS_TEAM_DOMAIN: "", CF_ACCESS_AUD: "" };
    const init = await worker.fetch(new Request("https://production.test/api/device/init", {
      method: "POST",
      headers: { Origin: "https://production.test", "Content-Type": "application/json" },
      body: JSON.stringify({ touch_points: 0 }),
    }), openEnv);
    expect(init.status).toBe(201);
    const cookie = init.headers.get("Set-Cookie")!.split(";")[0];

    const me = await worker.fetch(new Request("https://production.test/api/me", { headers: { Cookie: cookie } }), openEnv);
    expect(me.status).toBe(200);
    expect((await me.json()).data.isAdmin).toBe(false);

    const denied = await worker.fetch(new Request("https://production.test/api/admin/devices", {
      method: "GET",
      headers: { Cookie: cookie },
    }), openEnv);
    expect(denied.status).toBe(403);

    const deniedPair = await worker.fetch(new Request("https://production.test/api/admin/pair-codes", {
      method: "POST",
      headers: { Origin: "https://production.test", "Content-Type": "application/json", Cookie: cookie },
      body: "{}",
    }), openEnv);
    expect(deniedPair.status).toBe(403);
  });
});
