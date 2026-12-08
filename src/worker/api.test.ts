import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env, exports } from "cloudflare:workers";
import { applyD1Migrations, createExecutionContext, runInDurableObject, waitOnExecutionContext } from "cloudflare:test";
import { testMigrations } from "../../.tmp/test-migrations";
import { resetAccessCertificateCacheForTests } from "./access";
import { handleApi } from "./api";
import type { PrintHub } from "./hub";

const worker = exports.default as {
  fetch(request: Request, bindings: typeof env, context?: ExecutionContext): Promise<Response>;
};

beforeAll(async () => applyD1Migrations(env.DB, [...testMigrations]));
beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM print_jobs"),
    env.DB.prepare("DELETE FROM printer_hosts"),
    env.DB.prepare("DELETE FROM pair_codes"),
    env.DB.prepare("DELETE FROM devices"),
    env.DB.prepare("DELETE FROM rate_limits"),
  ]);
});

async function callApi(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.method && init.method !== "GET" && !headers.has("Origin")) headers.set("Origin", "https://127.0.0.1");
  if (init.method && init.method !== "GET" && !headers.has("Content-Type")) { headers.set("Content-Type", "application/json"); if (!init.body) init = { ...init, body: "{}" }; }
  if (headers.get("Cookie")?.includes("printer_session=")) headers.set("X-Printer-Session", "a".repeat(32));
  return worker.fetch(new Request(`https://127.0.0.1${path}`, { ...init, headers }), env);
}

async function initDevice(options: { userAgent?: string; ip?: string; touchPoints?: number } = {}): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (options.userAgent) headers.set("User-Agent", options.userAgent);
  if (options.ip) headers.set("CF-Connecting-IP", options.ip);
  return callApi("/api/device/init", {
    method: "POST",
    headers,
    body: JSON.stringify({ touch_points: options.touchPoints ?? 0 }),
  });
}

function encodeBase64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function withAdminHeaders<T>(run: (headers: Headers) => Promise<T>): Promise<T> {
  const keyPair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const publicKey = await crypto.subtle.exportKey("jwk", keyPair.publicKey) as JsonWebKey & { kid: string };
  publicKey.kid = "test-access-kid";
  const now = Math.floor(Date.now() / 1000);
  const header = encodeBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", kid: publicKey.kid, typ: "JWT" })));
  const claims = encodeBase64Url(new TextEncoder().encode(JSON.stringify({
    aud: "test-access-audience",
    iss: "https://test.cloudflareaccess.com",
    exp: now + 300,
    nbf: now - 1,
    email: "admin@example.test",
  })));
  const signingInput = `${header}.${claims}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keyPair.privateKey, new TextEncoder().encode(signingInput));
  const assertion = `${signingInput}.${encodeBase64Url(new Uint8Array(signature))}`;
  try {
    if (env.ENVIRONMENT === "development") {
      return await run(new Headers({ "X-Dev-Admin-Email": "admin@example.test" }));
    }
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ keys: [publicKey] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })));
    resetAccessCertificateCacheForTests();
    return await run(new Headers({ "Cf-Access-Jwt-Assertion": assertion }));
  } finally {
    vi.unstubAllGlobals();
    resetAccessCertificateCacheForTests();
  }
}

async function senderSession(_hostName = "Client-01"): Promise<string> {
  const response = await callApi("/api/device/init", { method: "POST", body: '{}', headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36" } });
  expect(response.status).toBe(201);
  return response.headers.get("Set-Cookie")!.split(";")[0];
}
async function printerSession(_hostName = "Printer-01"): Promise<{ cookie: string; code: string; sessionId: string }> {
  const sessionId = "a".repeat(32);
  const cookie = await senderSession();
  const response = await callApi("/api/printer/register", { method: "POST", headers: { Cookie: cookie, "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36" }, body: JSON.stringify({ session_id: sessionId }) });
  expect(response.status).toBe(201);
  const { code } = (await response.json()).data as { code: string };
  return { cookie: cookie + "; " + response.headers.get("Set-Cookie")!.split(";")[0], code, sessionId };
}

async function createJob(token: string, hostCode: string, idempotencyKey = crypto.randomUUID()): Promise<string> {
  const form = new FormData();
  form.set("file", new File(["%PDF-1.7\nfixture"], "contract.pdf", { type: "application/pdf" }));
  form.set("copies", "1");
  form.set("paperSize", "A4");
  form.set("orientation", "PORTRAIT");
  form.set("colorMode", "MONO");
  const response = await callApi("/api/jobs", {
    method: "POST",
    headers: { Cookie: token, "Idempotency-Key": idempotencyKey },
    body: JSON.stringify({ hostCode, fileName: (form.get("file") as File).name, fileBase64: btoa(await (form.get("file") as File).text()), copies: form.get("copies"), paperSize: form.get("paperSize"), orientation: form.get("orientation"), colorMode: form.get("colorMode") }),
  });
  const body = await response.json() as { data: { job: { id: string } } };
  expect(response.status).toBe(201);
  return body.data.job.id;
}

describe("API trust boundaries", () => {
  it("creates an opaque device and returns its information only through /api/me", async () => {
    const initialized = await initDevice({
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    });
    expect(initialized.status).toBe(201);
    const payload = await initialized.json();
    expect(payload.data).toEqual({ initialized: true });
    const setCookie = initialized.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toMatch(/^__Host-etp_dev=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=34560000; Secure$/);

    const cookie = setCookie.split(";", 1)[0];
    const me = await callApi("/api/me", { headers: { Cookie: cookie } });
    expect(me.status).toBe(200);
    const meBody = await me.json();
    expect(meBody.data).toMatchObject({
      device: {
        seq: 1,
        label: "Máy 1 · Windows · Chrome",
        autoLabel: "Máy 1 · Windows · Chrome",
        os: "Windows",
        browser: "Chrome",
        deviceType: "desktop",
        printerPaired: false,
      },
      isAdmin: false,
    });
    expect(JSON.stringify(meBody)).not.toContain(cookie.split("=")[1]);
  });

  it("uses the development cookie only on the local 127.0.0.1 origin", async () => {
    const response = await worker.fetch(new Request("http://127.0.0.1:8787/api/device/init", {
      method: "POST",
      headers: { Origin: "http://127.0.0.1:8787", "Content-Type": "application/json" },
      body: JSON.stringify({ touch_points: 1 }),
    }), env);
    expect(response.status).toBe(201);
    expect(response.headers.get("Set-Cookie")).toMatch(/^etp_dev=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=34560000$/);
  });

  it("does not create a second device for a valid cookie and replaces an invalid cookie", async () => {
    const first = await initDevice();
    const originalCookie = first.headers.get("Set-Cookie")?.split(";", 1)[0] ?? "";
    const repeat = await callApi("/api/device/init", {
      method: "POST",
      headers: { Cookie: originalCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ touch_points: 0 }),
    });
    expect(repeat.status).toBe(200);
    expect(repeat.headers.get("Set-Cookie")).toBeNull();
    const total = await env.DB.prepare("SELECT COUNT(*) AS count FROM devices").first<{ count: number }>();
    expect(total?.count).toBe(1);

    const replaced = await callApi("/api/device/init", {
      method: "POST",
      headers: { Cookie: "__Host-etp_dev=" + "0".repeat(64), "Content-Type": "application/json" },
      body: JSON.stringify({ touch_points: 0 }),
    });
    expect(replaced.status).toBe(201);
    expect(replaced.headers.get("Set-Cookie")).not.toBeNull();
  });

  it("allocates unique ordered sequence numbers for concurrent device initialization", async () => {
    const responses = await Promise.all(Array.from({ length: 8 }, (_, index) => initDevice({ ip: `192.0.2.${index + 1}` })));
    expect(responses.every((response) => response.status === 201)).toBe(true);
    const rows = await env.DB.prepare("SELECT seq FROM devices ORDER BY seq").all<{ seq: number }>();
    const sequence = rows.results.map((row) => row.seq);
    expect(new Set(sequence).size).toBe(8);
    expect(sequence.every((value, index) => index === 0 || value > sequence[index - 1])).toBe(true);
    expect(sequence[sequence.length - 1] - sequence[0]).toBe(7);
  });

  it("limits new-device creation by a keyed IP hash without storing the address", async () => {
    const responses: Response[] = [];
    for (let attempt = 0; attempt < 21; attempt += 1) {
      if (attempt > 0 && attempt % 9 === 0) {
        await env.DB.prepare("DELETE FROM devices").run();
      }
      responses.push(await initDevice({ ip: "198.51.100.44" }));
    }
    expect(responses.slice(0, 20).every((response) => response.status === 201)).toBe(true);
    expect(responses[20].status).toBe(429);
    expect(responses[20].headers.get("Retry-After")).not.toBeNull();
    const rows = await env.DB.prepare("SELECT key FROM rate_limits").all<{ key: string }>();
    expect(JSON.stringify(rows.results)).not.toContain("198.51.100.44");
    expect(JSON.stringify(rows.results)).not.toContain("CF-Connecting-IP");
  });

  it("reports blocked cookies when /api/me has no device cookie", async () => {
    const response = await callApi("/api/me");
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe("NO_DEVICE");
  });

  it("pairs a device once with a hashed, expiring, admin-created code", async () => {
    const device = await initDevice({ ip: "198.51.100.91" });
    const deviceCookie = device.headers.get("Set-Cookie")?.split(";", 1)[0] ?? "";
    const created = await withAdminHeaders((headers) => callApi("/api/admin/pair-codes", {
      method: "POST",
      headers: new Headers([...headers, ["Content-Type", "application/json"]] as HeadersInit),
      body: "{}",
    }));
    expect(created.status).toBe(201);
    const payload = await created.json();
    const code = payload.data.code as string;
    expect(code).toMatch(/^[A-HJ-KM-NP-Z2-9]{6}$/);
    expect(JSON.stringify(payload)).not.toMatch(/code_hash|created_by/);

    const pair = await callApi("/api/printer/pair", {
      method: "POST",
      headers: { Cookie: deviceCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ code: ` ${code.slice(0, 3).toLowerCase()}-${code.slice(3).toLowerCase()} ` }),
    });
    expect(pair.status).toBe(200);
    expect((await pair.json()).data.printerPaired).toBe(true);

    const replay = await callApi("/api/printer/pair", {
      method: "POST",
      headers: { Cookie: deviceCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    expect(replay.status).toBe(401);
    expect((await replay.json()).error.code).toBe("PAIR_CODE_INVALID");
    const stored = await env.DB.prepare("SELECT code_hash, used_at, used_by_device FROM pair_codes LIMIT 1")
      .first<{ code_hash: string; used_at: number | null; used_by_device: string | null }>();
    expect(stored?.code_hash).not.toBe(code);
    expect(stored?.used_at).not.toBeNull();
    expect(stored?.used_by_device).not.toBeNull();
  });

  it("returns one indistinguishable code error for wrong and expired codes, then locks attempts", async () => {
    const device = await initDevice({ ip: "198.51.100.92" });
    const deviceCookie = device.headers.get("Set-Cookie")?.split(";", 1)[0] ?? "";
    const created = await withAdminHeaders((headers) => callApi("/api/admin/pair-codes", {
      method: "POST",
      headers: new Headers([...headers, ["Content-Type", "application/json"]] as HeadersInit),
      body: "{}",
    }));
    const { code } = (await created.json()).data;
    await env.DB.prepare("UPDATE pair_codes SET expires_at = 1").run();
    const expired = await callApi("/api/printer/pair", {
      method: "POST",
      headers: { Cookie: deviceCookie, "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.71" },
      body: JSON.stringify({ code }),
    });
    const wrong = await callApi("/api/printer/pair", {
      method: "POST",
      headers: { Cookie: deviceCookie, "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.71" },
      body: JSON.stringify({ code: "ABCDEF" }),
    });
    expect(expired.status).toBe(wrong.status);
    expect((await expired.json()).error.code).toBe("PAIR_CODE_INVALID");
    expect((await wrong.json()).error.code).toBe("PAIR_CODE_INVALID");
    for (let attempt = 2; attempt < 5; attempt += 1) {
      await callApi("/api/printer/pair", {
        method: "POST",
        headers: { Cookie: deviceCookie, "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.71" },
        body: JSON.stringify({ code: "ABCDEF" }),
      });
    }
    const locked = await callApi("/api/printer/pair", {
      method: "POST",
      headers: { Cookie: deviceCookie, "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.71" },
      body: JSON.stringify({ code: "ABCDEF" }),
    });
    expect(locked.status).toBe(429);
    expect((await locked.json()).error.code).toBe("PAIR_LOCKED");
    expect(locked.headers.get("Retry-After")).toBe("900");
  });

  it("allows only authenticated administrators to manage device labels and revoke pairing", async () => {
    const device = await initDevice({ ip: "198.51.100.93" });
    const deviceCookie = device.headers.get("Set-Cookie")?.split(";", 1)[0] ?? "";
    const me = await callApi("/api/me", { headers: { Cookie: deviceCookie } });
    const deviceId = (await me.json()).data.device.id as string;

    const denied = await callApi("/api/admin/devices", { headers: { Cookie: deviceCookie } });
    expect(denied.status).toBe(403);

    const authorized = await withAdminHeaders(async (adminHeaders) => {
      const list = await callApi("/api/admin/devices", { headers: adminHeaders });
      expect(list.status).toBe(200);
      const renamed = await callApi(`/api/admin/devices/${deviceId}`, {
        method: "PATCH",
        headers: new Headers([...adminHeaders, ["Content-Type", "application/json"]] as HeadersInit),
        body: JSON.stringify({ label: "  Máy tiếp nhận  " }),
      });
      expect(renamed.status).toBe(200);
      expect((await renamed.json()).data.device.label).toBe("Máy tiếp nhận");
      const invalidLabel = await callApi(`/api/admin/devices/${deviceId}`, {
        method: "PATCH",
        headers: new Headers([...adminHeaders, ["Content-Type", "application/json"]] as HeadersInit),
        body: JSON.stringify({ label: "x".repeat(41) }),
      });
      expect(invalidLabel.status).toBe(422);
      return true;
    });
    expect(authorized).toBe(true);
  });

  it("requires a device for job submission and removes self-service name editing", async () => {
    expect((await callApi("/api/jobs", { method: "POST" })).status).toBe(401);
    expect((await callApi("/api/settings/host", { method: "POST" })).status).toBe(404);
  });

  it("accepts any non-empty file format (docx, txt, custom) while still rejecting empty files", async () => {
    const token = await senderSession();
    const host = await printerSession();
    const response = await callApi("/api/jobs", {
      method: "POST",
      headers: { Cookie: token, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        hostCode: host.code,
        fileName: "hop-dong.docx",
        fileBase64: btoa("PK\x03\x04word document"),
        copies: "1",
        paperSize: "A4",
        orientation: "PORTRAIT",
        colorMode: "MONO",
      }),
    });
    expect(response.status).toBe(201);
    const created = (await response.json()).data.job;
    expect(created.fileName).toBe("hop-dong.docx");
    expect(created.contentType).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");

    const fileRes = await callApi(`/api/jobs/${created.id}/file`, { headers: { Cookie: token } });
    expect(fileRes.status).toBe(200);
    expect(fileRes.headers.get("Content-Disposition")).toContain("attachment;");

    const emptyRes = await callApi("/api/jobs", {
      method: "POST",
      headers: { Cookie: token, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        hostCode: host.code,
        fileName: "empty.txt",
        fileBase64: "",
        copies: "1",
        paperSize: "A4",
        orientation: "PORTRAIT",
        colorMode: "MONO",
      }),
    });
    expect(emptyRes.status).toBe(422);
    expect((await emptyRes.json()).error.code).toBe("EMPTY_FILE");
  });

  it("atomically gives a queued job to only one concurrent claimant", async () => {
    const sender = await senderSession();
    const printer = await printerSession();
    await createJob(sender, printer.code);
    const headers = { Cookie: printer.cookie };
    const [firstResponse, secondResponse] = await Promise.all([
      callApi("/api/printer/claim", { method: "POST", headers }),
      callApi("/api/printer/claim", { method: "POST", headers }),
    ]);
    const first = await firstResponse.json() as { data: { job: { id: string } | null } };
    const second = await secondResponse.json() as { data: { job: { id: string } | null } };
    expect(firstResponse.status).toBe(200);
    expect(secondResponse.status).toBe(200);
    expect([first.data.job, second.data.job].filter(Boolean)).toHaveLength(1);
  });

  it("streams the stored PDF only to the authenticated active printer", async () => {
    const sender = await senderSession();
    const printer = await printerSession();
    const id = await createJob(sender, printer.code);

    const claimed = await callApi("/api/printer/claim", { method: "POST", headers: { Cookie: printer.cookie } });
    expect(claimed.status).toBe(200);
    expect((await claimed.json()).data.job.id).toBe(id);

    const file = await callApi(`/api/printer/jobs/${id}/file?session_id=${"a".repeat(32)}`, {
      headers: { Cookie: printer.cookie },
    });
    expect(file.status).toBe(200);
    expect(file.headers.get("Content-Type")).toBe("application/pdf");
    expect(file.headers.get("Cache-Control")).toBe("no-store, private, max-age=0");
    expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual(
      Array.from(new TextEncoder().encode("%PDF-1.7\nfixture")),
    );
  });

  it("lets the active printer report failed or uncertain outcomes and resolve uncertainty", async () => {
    const sender = await senderSession();
    const printer = await printerSession();
    const id = await createJob(sender, printer.code);
    const claimed = await callApi("/api/printer/claim", {
      method: "POST",
      headers: { Cookie: printer.cookie },
    });
    expect(claimed.status).toBe(200);

    const printing = await callApi(`/api/printer/jobs/${id}/status`, {
      method: "POST",
      headers: { Cookie: printer.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "PRINTING" }),
    });
    expect(printing.status).toBe(200);

    const uncertain = await callApi(`/api/printer/jobs/${id}/status`, {
      method: "POST",
      headers: { Cookie: printer.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "UNCERTAIN" }),
    });
    expect(uncertain.status).toBe(200);
    expect((await uncertain.json()).data.job.status).toBe("UNCERTAIN");

    const failed = await callApi(`/api/printer/jobs/${id}/status`, {
      method: "POST",
      headers: { Cookie: printer.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "FAILED" }),
    });
    expect(failed.status).toBe(200);
    expect((await failed.json()).data.job.status).toBe("FAILED");
  });

  it("counts completion day instead of creation day", async () => {
    const sender = await senderSession();
    const printer = await printerSession();
    const id = await createJob(sender, printer.code);
    await env.DB.prepare("UPDATE print_jobs SET created_at = ? WHERE id = ?")
      .bind(Math.floor(Date.now() / 1000) - 2 * 86_400, id)
      .run();
    await callApi("/api/printer/claim", { method: "POST", headers: { Cookie: printer.cookie } });
    await callApi(`/api/printer/jobs/${id}/status`, {
      method: "POST",
      headers: { Cookie: printer.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "PRINTING" }),
    });
    await callApi(`/api/printer/jobs/${id}/status`, {
      method: "POST",
      headers: { Cookie: printer.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "COMPLETED" }),
    });

    const response = await callApi("/api/printer/queue", { headers: { Cookie: printer.cookie } });
    expect((await response.json()).data.completedToday).toBe(1);
  });

  it("returns 410 after a job's server-side TTL expires", async () => {
    const sender = await senderSession();
    const printer = await printerSession();
    const id = await createJob(sender, printer.code);
    await env.DB.prepare("UPDATE print_jobs SET expires_at = ? WHERE id = ?")
      .bind(Math.floor(Date.now() / 1000) - 1, id)
      .run();
    const response = await callApi(`/api/jobs/${id}`, {
      headers: { Cookie: sender },
    });
    expect(response.status).toBe(410);
    expect((await response.json()).error.code).toBe("JOB_EXPIRED");
  });

  it("locks out another tab on the same host device even when cookies match", async () => {
    const { cookie } = await printerSession();
    const response = await callApi("/api/printer/register", { method: "POST", headers: { Cookie: cookie, "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36" }, body: JSON.stringify({ session_id: "b".repeat(32) }) });
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("PRINTER_BUSY");
  });

  it("releases the active printer lock via POST /api/printer/release so another session can register cleanly", async () => {
    const { cookie, sessionId } = await printerSession();
    const release = await callApi("/api/printer/release", {
      method: "POST",
      headers: { Cookie: cookie, "X-Printer-Session": sessionId },
      body: JSON.stringify({ session_id: sessionId }),
    });
    expect(release.status).toBe(200);
    expect((await release.json()).data.released).toBe(true);

    const next = await callApi("/api/printer/register", {
      method: "POST",
      headers: { Cookie: cookie, "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36" },
      body: JSON.stringify({ session_id: "b".repeat(32) }),
    });
    expect(next.status).toBe(201);
  });

  it("rejects cross-origin state-changing requests", async () => {
    const response = await callApi("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://untrusted.example" },
      body: JSON.stringify({ role: "sender", hostName: "Client-01" }),
    });
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("INVALID_ORIGIN");
  });

  it("requires an Origin header on every state-changing request", async () => {
    const response = await worker.fetch(new Request("https://127.0.0.1/api/device/init", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ touch_points: 0 }),
    }), env);
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("INVALID_ORIGIN");
  });

  it("decodes valid whitespace/unpadded base64 and rejects malformed base64 payloads", async () => {
    const token = await senderSession();
    const printer = await printerSession();
    const raw = "%PDF-1.7\na";
    const unpadded = btoa(raw).replace(/=+$/, "");
    const withWhitespace = `${unpadded.slice(0, 4)}\n ${unpadded.slice(4)}`;
    const valid = await callApi("/api/jobs", {
      method: "POST",
      headers: { Cookie: token, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        hostCode: printer.code,
        fileName: "whitespace.pdf",
        fileBase64: withWhitespace,
        copies: 1,
        paperSize: "A4",
        orientation: "PORTRAIT",
        colorMode: "MONO",
      }),
    });
    expect(valid.status).toBe(201);

    const malformed = await callApi("/api/jobs", {
      method: "POST",
      headers: { Cookie: token, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        hostCode: printer.code,
        fileName: "bad.pdf",
        fileBase64: "JVBERi0x$",
        copies: 1,
        paperSize: "A4",
        orientation: "PORTRAIT",
        colorMode: "MONO",
      }),
    });
    expect(malformed.status).toBe(422);
  });

  it("allows only 1 active printer host at a time and isolates queues after handoff with code rotation", async () => {
    const sender = await senderSession();
    const hostA = await printerSession();
    const jobA = await createJob(sender, hostA.code);

    const desktopUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";
    const blockedHostInit = await initDevice({ ip: "198.51.100.77", userAgent: desktopUa });
    const blockedCookie = blockedHostInit.headers.get("Set-Cookie")?.split(";", 1)[0] ?? "";
    const blockedReg = await callApi("/api/printer/register", {
      method: "POST",
      headers: { Cookie: blockedCookie, "User-Agent": desktopUa },
      body: JSON.stringify({ session_id: "b".repeat(32), force: true }),
    });
    expect(blockedReg.status).toBe(409);
    expect((await blockedReg.json()).error.code).toBe("PRINTER_BUSY");

    await callApi("/api/printer/release", {
      method: "POST",
      headers: { Cookie: hostA.cookie, "X-Printer-Session": hostA.sessionId },
      body: JSON.stringify({ session_id: hostA.sessionId }),
    });

    const hostB = await printerSession();
    const claimB = await callApi("/api/printer/claim", { method: "POST", headers: { Cookie: hostB.cookie } });
    expect((await claimB.json()).data.job).toBeNull();

    await callApi("/api/printer/release", {
      method: "POST",
      headers: { Cookie: hostB.cookie, "X-Printer-Session": hostB.sessionId },
      body: JSON.stringify({ session_id: hostB.sessionId }),
    });

    const reclaimed = await callApi("/api/printer/register", {
      method: "POST",
      headers: { Cookie: hostA.cookie.split("; ")[0], "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36" },
      body: JSON.stringify({ session_id: hostA.sessionId }),
    });
    expect(reclaimed.status).toBe(201);
    const nextHostCookie = `${hostA.cookie.split("; ")[0]}; ${reclaimed.headers.get("Set-Cookie")!.split(";", 1)[0]}`;

    const rotated = await callApi("/api/printer/rotate-code", { method: "POST", headers: { Cookie: nextHostCookie }, body: "{}" });
    expect(rotated.status).toBe(200);
    const nextCode = (await rotated.json()).data.code as string;
    expect(nextCode).toMatch(/^[A-HJ-KM-NP-Z2-9]{6}$/);

    const oldStatus = await callApi(`/api/status?code=${hostA.code}`);
    expect((await oldStatus.json()).data.active).toBe(false);
    const newStatus = await callApi(`/api/status?code=${nextCode}`);
    expect((await newStatus.json()).data.active).toBe(true);

    const claimA = await callApi("/api/printer/claim", { method: "POST", headers: { Cookie: nextHostCookie } });
    expect((await claimA.json()).data.job.id).toBe(jobA);
  });

  it("claims and returns queue overview in one atomic /api/printer/sync call", async () => {
    const sender = await senderSession();
    const printer = await printerSession();
    const jobId = await createJob(sender, printer.code);

    const syncRes = await callApi("/api/printer/sync", { method: "POST", headers: { Cookie: printer.cookie }, body: "{}" });
    expect(syncRes.status).toBe(200);
    const syncData = (await syncRes.json()).data as { code: string; claimedJob: { id: string; status: string } | null; jobs: { id: string }[] };
    expect(syncData.code).toBe(printer.code);
    expect(syncData.claimedJob?.id).toBe(jobId);
    expect(syncData.claimedJob?.status).toBe("CLAIMED");
    expect(syncData.jobs.some((j) => j.id === jobId)).toBe(true);
  });

  it("stores and returns extended Ctrl+P printSettings", async () => {
    const sender = await senderSession();
    const printer = await printerSession();
    const res = await callApi("/api/jobs", {
      method: "POST",
      headers: { Cookie: sender, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        hostCode: printer.code,
        fileName: "ctrlp.pdf",
        fileBase64: btoa("%PDF-1.7\nctrlp"),
        copies: 2,
        paperSize: "A3",
        orientation: "LANDSCAPE",
        colorMode: "COLOR",
        printSettings: {
          pageRange: "custom",
          pageRangeText: "1-3, 5",
          pagesPerSheet: 4,
          margin: "minimum",
          scaleMode: "fit-page",
          duplex: "long-edge",
        },
      }),
    });
    expect(res.status).toBe(201);
    const job = (await res.json()).data.job as { paperSize: string; printSettings: { pageRange: string; pageRangeText: string; pagesPerSheet: number; duplex: string } };
    expect(job.paperSize).toBe("A3");
    expect(job.printSettings.pageRange).toBe("custom");
    expect(job.printSettings.pageRangeText).toBe("1-3, 5");
    expect(job.printSettings.pagesPerSheet).toBe(4);
    expect(job.printSettings.duplex).toBe("long-edge");
  });

  it("streams a queued job file only to its owner sender until expired or deleted", async () => {
    const sender = await senderSession();
    const other = await senderSession();
    const printer = await printerSession();
    const jobId = await createJob(sender, printer.code);

    const own = await callApi(`/api/jobs/${jobId}/file`, { headers: { Cookie: sender } });
    expect(own.status).toBe(200);
    expect(own.headers.get("Content-Type")).toBe("application/pdf");

    const stolen = await callApi(`/api/jobs/${jobId}/file`, { headers: { Cookie: other } });
    expect(stolen.status).toBe(404);

    await callApi(`/api/jobs/${jobId}/cancel`, { method: "POST", headers: { Cookie: sender } });
    const afterCancel = await callApi(`/api/jobs/${jobId}/file`, { headers: { Cookie: sender } });
    expect(afterCancel.status).toBe(410);
  });

  it("purges expired jobs from GET /api/jobs and POST /api/printer/sync immediately", async () => {
    const sender = await senderSession();
    const printer = await printerSession();
    const activeId = await createJob(sender, printer.code);
    const expiredId = await createJob(sender, printer.code);
    await env.DB.prepare("UPDATE print_jobs SET expires_at = ? WHERE id = ?")
      .bind(Math.floor(Date.now() / 1000) - 1, expiredId)
      .run();

    const senderListRes = await callApi("/api/jobs", { headers: { Cookie: sender } });
    expect(senderListRes.status).toBe(200);
    const senderList = await senderListRes.json();
    expect(senderList.data.jobs.map((j: { id: string }) => j.id)).toEqual([activeId]);

    const expiredInDbAfterSender = await env.DB.prepare("SELECT id FROM print_jobs WHERE id = ?").bind(expiredId).first();
    expect(expiredInDbAfterSender).toBeNull();

    const expired2Id = await createJob(sender, printer.code);
    await env.DB.prepare("UPDATE print_jobs SET expires_at = ? WHERE id = ?")
      .bind(Math.floor(Date.now() / 1000) - 1, expired2Id)
      .run();

    const syncRes = await callApi("/api/printer/sync", {
      method: "POST",
      headers: { Cookie: printer.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: printer.sessionId }),
    });
    expect(syncRes.status).toBe(200);
    const syncData = await syncRes.json();
    expect(syncData.data.jobs.map((j: { id: string }) => j.id)).toEqual([activeId]);
    expect(typeof syncData.data.connectedSenders).toBe("number");

    const expired2InDbAfterPrinter = await env.DB.prepare("SELECT id FROM print_jobs WHERE id = ?").bind(expired2Id).first();
    expect(expired2InDbAfterPrinter).toBeNull();
  });

  it("lets the current device rename its own display label via PATCH /api/me", async () => {
    const cookie = await senderSession();
    const renamed = await callApi("/api/me", {
      method: "PATCH",
      headers: { Cookie: cookie },
      body: JSON.stringify({ label: "  DESKTOP-QUAY1  " }),
    });
    expect(renamed.status).toBe(200);
    expect((await renamed.json()).data.device.label).toBe("DESKTOP-QUAY1");

    const me = await callApi("/api/me", { headers: { Cookie: cookie } });
    expect((await me.json()).data.device.label).toBe("DESKTOP-QUAY1");
  });

  it("auto-rotates the 6-char host code after 10 minutes with zero connected senders", async () => {
    const hostCookie = await senderSession();
    const senderCookie = await senderSession();
    const regCtx = createExecutionContext();
    const regRes = await worker.fetch(new Request("https://127.0.0.1/api/printer/register", {
      method: "POST",
      headers: {
        Origin: "https://127.0.0.1",
        "Content-Type": "application/json",
        Cookie: hostCookie,
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
      },
      body: JSON.stringify({ session_id: "b".repeat(32) }),
    }), env, regCtx);
    await waitOnExecutionContext(regCtx);
    expect(regRes.status).toBe(201);
    const { hostId, code: originalCode, idleRotateAt } = (await regRes.json()).data as {
      hostId: string;
      code: string;
      idleRotateAt: number;
    };
    expect(idleRotateAt).toBeGreaterThan(0);

    await env.DB.prepare("UPDATE printer_hosts SET lease_expires_at = ? WHERE id = ?")
      .bind(idleRotateAt + 1200, hostId)
      .run();

    const hub = env.PRINT_HUB!.get(env.PRINT_HUB!.idFromName(hostId));
    const beforeDeadline = await runInDurableObject(hub, (instance) => (instance as unknown as PrintHub).processIdleRotation(idleRotateAt - 10));
    expect(beforeDeadline).toBeNull();

    const rotatedCode = await runInDurableObject(hub, (instance) => (instance as unknown as PrintHub).processIdleRotation(idleRotateAt + 1));
    expect(rotatedCode).toBeTruthy();
    expect(rotatedCode).not.toBe(originalCode);

    const oldStatus = await (await callApi(`/api/status?code=${originalCode}`)).json();
    expect(oldStatus.data.active).toBe(false);
    expect(oldStatus.data.code).toBeNull();

    const newStatus = await (await callApi(`/api/status?code=${rotatedCode}`)).json();
    expect(newStatus.data.active).toBe(true);
    expect(newStatus.data.code).toBe(rotatedCode);

    const publicStatus = await (await callApi("/api/status")).json();
    expect(publicStatus.data.active).toBe(true);
    expect(publicStatus.data.code).toBeUndefined();

    const jobId = await createJob(senderCookie, rotatedCode!);
    expect(jobId).toBeTruthy();
    await env.DB.prepare("UPDATE print_jobs SET expires_at = ? WHERE id = ?")
      .bind(idleRotateAt + 1000, jobId)
      .run();
    const deferredWithActiveJob = await runInDurableObject(hub, (instance) => (instance as unknown as PrintHub).processIdleRotation(idleRotateAt + 700));
    expect(deferredWithActiveJob).toBeNull();
  });

  it("syncs the host printer list to clients and stores chosen printerName on print jobs", async () => {
    const printer = await printerSession();
    const sender = await senderSession();

    const unauth = await callApi("/api/printer/printers", {
      method: "POST",
      headers: { Cookie: sender },
      body: JSON.stringify({ printers: [{ name: "Fake Printer" }] }),
    });
    expect(unauth.status).toBe(401);

    const publish = await callApi("/api/printer/printers", {
      method: "POST",
      headers: { Cookie: printer.cookie },
      body: JSON.stringify({
        printers: [
          { name: "  EPSON L3210 Series  ", isDefault: true, status: "Sẵn sàng" },
          { name: "epson l3210 series", isDefault: false },
          { name: "Canon LBP 2900", isDefault: false, status: "Sẵn sàng" },
        ],
      }),
    });
    expect(publish.status).toBe(200);
    const published = await publish.json();
    expect(published.data.printers).toEqual([
      { name: "EPSON L3210 Series", isDefault: true, status: "Sẵn sàng" },
      { name: "Canon LBP 2900", isDefault: false, status: "Sẵn sàng" },
    ]);

    const statusRes = await (await callApi(`/api/status?code=${printer.code}`)).json();
    expect(statusRes.data.printers).toEqual(published.data.printers);

    const submit = await callApi("/api/jobs", {
      method: "POST",
      headers: { Cookie: sender, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        hostCode: printer.code,
        fileName: "mau.pdf",
        fileBase64: btoa("%PDF-1.7\nprinter-pick"),
        copies: 1,
        paperSize: "A4",
        orientation: "PORTRAIT",
        colorMode: "COLOR",
        printSettings: { printerName: "Canon LBP 2900", paperSize: "A4", duplex: "one-sided" },
      }),
    });
    expect(submit.status).toBe(201);
    const created = await submit.json();
    expect(created.data.job.printSettings.printerName).toBe("Canon LBP 2900");
  });

  it("reports live connected sender details in POST /api/printer/sync", async () => {
    const printer = await printerSession();
    const sender = await senderSession();
    await callApi("/api/me", {
      method: "PATCH",
      headers: { Cookie: sender },
      body: JSON.stringify({ label: "Quay-Thu-Ngan" }),
    });

    const wsRes = await callApi(`/api/ws?role=sender&code=${printer.code}`, {
      headers: { Cookie: sender, Upgrade: "websocket" },
    });
    expect(wsRes.status).toBe(101);
    const ws = wsRes.webSocket!;
    ws.accept();

    const syncRes = await callApi("/api/printer/sync", {
      method: "POST",
      headers: { Cookie: printer.cookie },
      body: JSON.stringify({ session_id: printer.sessionId }),
    });
    expect(syncRes.status).toBe(200);
    const syncData = (await syncRes.json()).data as {
      connectedSenders: number;
      senders: Array<{ label: string; deviceType: string }>;
    };
    expect(syncData.connectedSenders).toBe(1);
    expect(syncData.senders).toHaveLength(1);
    expect(syncData.senders[0].label).toBe("Quay-Thu-Ngan");
    ws.close();
  });

  it("preserves exact original filename including parentheses, accents, and extension case", async () => {
    const printer = await printerSession();
    const sender = await senderSession();
    const originalName = "ĐỀ ÔN (1) [Bản chính] - 2026.DOCX";

    const submit = await callApi("/api/jobs", {
      method: "POST",
      headers: { Cookie: sender, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        hostCode: printer.code,
        fileName: `C:\\Users\\Demo\\${originalName}`,
        fileBase64: btoa("word-doc-content"),
        copies: 1,
        paperSize: "A4",
        orientation: "PORTRAIT",
        colorMode: "COLOR",
      }),
    });
    expect(submit.status).toBe(201);
    const created = (await submit.json()).data.job as { id: string; fileName: string };
    expect(created.fileName).toBe(originalName);

    const download = await callApi(`/api/jobs/${created.id}/file?download=1`, { headers: { Cookie: sender } });
    expect(download.status).toBe(200);
    const disp = download.headers.get("Content-Disposition") ?? "";
    expect(disp).toContain("attachment; filename*=UTF-8''");
    expect(decodeURIComponent(disp.split("filename*=UTF-8''")[1])).toBe(originalName);
  });

  it("reports readiness on /api/ready and returns 503 when storage config is missing", async () => {
    const healthRes = await callApi("/api/health");
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as { data: { status: string } };
    expect(healthBody.data).toEqual({ status: "ok" });

    const readyRes = await callApi("/api/ready");
    expect(readyRes.status).toBe(200);
    const readyBody = (await readyRes.json()) as { data: { status: string; db: string; storage: string } };
    expect(readyBody.data).toEqual({ status: "ready", db: "ok", storage: "ok" });

    const brokenRes = await handleApi(new Request("https://127.0.0.1/api/ready"), {
      ...env,
      NEON_STORAGE_BUCKET: "",
    });
    expect(brokenRes.status).toBe(503);
  });
});
