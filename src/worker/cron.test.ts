import { beforeAll, describe, expect, it, vi } from "vitest";
import { env, exports } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { testMigrations } from "../../.tmp/test-migrations";
import { runCleanup } from "./cron";
import { testFileStorage } from "./file-storage.test-support";

const worker = exports.default as {
  fetch(request: Request, bindings: typeof env, context?: ExecutionContext): Promise<Response>;
};

beforeAll(async () => applyD1Migrations(env.DB, [...testMigrations]));

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.method && init.method !== "GET" && !headers.has("Origin")) headers.set("Origin", "https://127.0.0.1");
  if (init.method && init.method !== "GET" && !headers.has("Content-Type")) { headers.set("Content-Type", "application/json"); if (!init.body) init = { ...init, body: "{}" }; }
  if (headers.get("Cookie")?.includes("printer_session=")) headers.set("X-Printer-Session", "a".repeat(32));
  return worker.fetch(new Request(`https://127.0.0.1${path}`, { ...init, headers }), env);
}

async function createSender(_hostName = "Client-01"): Promise<string> {
  const response = await api("/api/device/init", { method: "POST", body: '{}', headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36" } });
  expect(response.status).toBe(201);
  return response.headers.get("Set-Cookie")!.split(";")[0];
}
async function createPrinter(_hostName = "Printer-01"): Promise<{ cookie: string; code: string }> {
  const cookie = await createSender();
  const response = await api("/api/printer/register", { method: "POST", headers: { Cookie: cookie, "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36" }, body: JSON.stringify({ session_id: "a".repeat(32) }) });
  expect(response.status).toBe(201);
  const { code } = (await response.json()).data as { code: string };
  return { cookie: cookie + "; " + response.headers.get("Set-Cookie")!.split(";")[0], code };
}

async function enqueue(token: string, hostCode: string): Promise<string> {
  const form = new FormData();
  form.set("file", new File(["%PDF-1.7\ncron fixture"], "cron.pdf", { type: "application/pdf" }));
  form.set("copies", "1");
  form.set("paperSize", "A4");
  form.set("orientation", "PORTRAIT");
  form.set("colorMode", "MONO");
  const response = await api("/api/jobs", {
    method: "POST",
    headers: { Cookie: token, "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({ hostCode, fileName: (form.get("file") as File).name, fileBase64: btoa(await (form.get("file") as File).text()), copies: form.get("copies"), paperSize: form.get("paperSize"), orientation: form.get("orientation"), colorMode: form.get("colorMode") }),
  });
  const body = await response.json() as { data: { job: { id: string } } };
  expect(response.status).toBe(201);
  return body.data.job.id;
}

async function row(id: string): Promise<{ status: string; file_key: string; file_deleted_at: number | null; attempt_count: number }> {
  const result = await env.DB.prepare(
    "SELECT status, file_key, file_deleted_at, attempt_count FROM print_jobs WHERE id = ?",
  ).bind(id).first<{ status: string; file_key: string; file_deleted_at: number | null; attempt_count: number }>();
  if (!result) throw new Error("Expected job row");
  return result;
}

describe("scheduled TTL and lease cleanup", () => {
  it("purges expired jobs and removes their Neon Object Storage files", async () => {
    const sender = await createSender();
    const printer = await createPrinter();
    const id = await enqueue(sender, printer.code);
    const existing = await row(id);
    expect(testFileStorage.has(existing.file_key)).toBe(true);
    await env.DB.prepare("UPDATE print_jobs SET expires_at = ? WHERE id = ?").bind(1, id).run();

    const summary = await runCleanup(env, 2);
    const remaining = await env.DB.prepare("SELECT id FROM print_jobs WHERE id = ?").bind(id).first();
    expect(summary.expiredJobs).toBe(1);
    expect(summary.deletedFiles).toBe(1);
    expect(remaining).toBeNull();
    expect(testFileStorage.has(existing.file_key)).toBe(false);
  });

  it("removes expired storage objects even when metadata was never committed", async () => {
    const expiredKey = `jobs/0000000001/${crypto.randomUUID()}`;
    const currentKey = `jobs/0000001500/${crypto.randomUUID()}`;
    await testFileStorage.put(expiredKey, new Uint8Array([1]), "application/pdf");
    await testFileStorage.put(currentKey, new Uint8Array([2]), "application/pdf");

    const summary = await runCleanup(env, 1201);

    expect(summary.deletedFiles).toBe(1);
    expect(testFileStorage.has(expiredKey)).toBe(false);
    expect(testFileStorage.has(currentKey)).toBe(true);
  });

  it("returns an abandoned claim to the queue and releases a stale printer lease", async () => {
    const sender = await createSender();
    const printer = await createPrinter();
    const id = await enqueue(sender, printer.code);
    const claim = await api("/api/printer/claim", {
      method: "POST",
      headers: { Cookie: printer.cookie },
    });
    expect(claim.status).toBe(200);
    await env.DB.prepare("UPDATE print_jobs SET lease_expires_at = 1 WHERE id = ?").bind(id).run();
    await env.DB.prepare("UPDATE printer_lock SET lease_expires_at = 1 WHERE singleton = 1").run();

    const summary = await runCleanup(env, 2);
    const recovered = await row(id);
    const lock = await env.DB.prepare("SELECT token_hash FROM printer_lock WHERE singleton = 1")
      .first<{ token_hash: string | null }>();
    expect(summary.recoveredClaims).toBe(1);
    expect(recovered.status).toBe("QUEUED");
    expect(recovered.attempt_count).toBe(1);
    expect(lock?.token_hash).toBeNull();
  });

  it("stops retrying a claim after the third attempt", async () => {
    const sender = await createSender();
    const printer = await createPrinter();
    const id = await enqueue(sender, printer.code);
    await api("/api/printer/claim", { method: "POST", headers: { Cookie: printer.cookie } });
    await env.DB.prepare("UPDATE print_jobs SET attempt_count = 3, lease_expires_at = 1 WHERE id = ?")
      .bind(id)
      .run();

    const summary = await runCleanup(env, 2);

    expect(summary.recoveredClaims).toBe(1);
    expect((await row(id)).status).toBe("FAILED");
  });

  it("marks a timed-out spooler operation UNCERTAIN and never requeues it", async () => {
    const sender = await createSender();
    const printer = await createPrinter();
    const id = await enqueue(sender, printer.code);
    await api("/api/printer/claim", { method: "POST", headers: { Cookie: printer.cookie } });
    const printing = await api(`/api/printer/jobs/${id}/status`, {
      method: "POST",
      headers: { Cookie: printer.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "PRINTING" }),
    });
    expect(printing.status).toBe(200);
    await env.DB.prepare("UPDATE print_jobs SET lease_expires_at = 1 WHERE id = ?").bind(id).run();

    const summary = await runCleanup(env, 2);
    expect(summary.uncertainPrints).toBe(1);
    expect((await row(id)).status).toBe("UNCERTAIN");
  });

  it("retains job row as EXPIRED and retries when object deletion fails", async () => {
    const sender = await createSender();
    const printer = await createPrinter();
    const id = await enqueue(sender, printer.code);
    const existing = await row(id);
    await env.DB.prepare("UPDATE print_jobs SET expires_at = ? WHERE id = ?").bind(1, id).run();

    const spy = vi.spyOn(testFileStorage, "delete").mockRejectedValue(new Error("Simulated storage failure"));
    try {
      const first = await runCleanup(env, 2);
      expect(first.expiredJobs).toBe(0);
      expect(first.fileDeleteFailures).toBeGreaterThanOrEqual(1);
      expect(first.deletedFiles).toBe(0);

      const retained = await row(id);
      expect(retained.status).toBe("EXPIRED");
      expect(retained.file_deleted_at).toBeNull();
      expect(testFileStorage.has(existing.file_key)).toBe(true);
    } finally {
      spy.mockRestore();
    }

    const retry = await runCleanup(env, 3);
    expect(retry.fileDeleteFailures).toBe(0);
    expect(retry.expiredJobs).toBe(1);
    expect(retry.deletedFiles).toBeGreaterThanOrEqual(1);
    expect(await env.DB.prepare("SELECT id FROM print_jobs WHERE id = ?").bind(id).first()).toBeNull();
    expect(testFileStorage.has(existing.file_key)).toBe(false);
  });
});
