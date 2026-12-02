import { beforeAll, describe, expect, it } from "vitest";
import { env, exports } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { testMigrations } from "../../.tmp/test-migrations";
import { runCleanup } from "./cron";

const worker = exports.default as {
  fetch(request: Request, bindings: typeof env, context?: ExecutionContext): Promise<Response>;
};

beforeAll(async () => applyD1Migrations(env.DB, [...testMigrations]));

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(`https://print.test${path}`, init), env);
}

async function createSender(hostName = "Client-01"): Promise<string> {
  const response = await api("/api/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role: "sender", hostName }),
  });
  const cookie = response.headers.get("Set-Cookie")?.split(";")[0];
  expect(response.status).toBe(201);
  if (!cookie) throw new Error("Expected HttpOnly sender cookie");
  return cookie;
}

async function createPrinter(hostName = "Printer-01"): Promise<string> {
  const response = await api("/api/printer/activate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hostName, code: "test-only-code" }),
  });
  const cookie = response.headers.get("Set-Cookie")?.split(";")[0];
  expect(response.status).toBe(201);
  if (!cookie) throw new Error("Expected HttpOnly printer cookie");
  return cookie;
}

async function enqueue(token: string): Promise<string> {
  const form = new FormData();
  form.set("file", new File(["%PDF-1.7\ncron fixture"], "cron.pdf", { type: "application/pdf" }));
  form.set("copies", "1");
  form.set("paperSize", "A4");
  form.set("orientation", "PORTRAIT");
  form.set("colorMode", "MONO");
  const response = await api("/api/jobs", {
    method: "POST",
    headers: { Cookie: token, "Idempotency-Key": crypto.randomUUID() },
    body: form,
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
  it("expires old jobs and removes their R2 objects", async () => {
    const sender = await createSender();
    const id = await enqueue(sender);
    const existing = await row(id);
    expect(await env.FILES.get(existing.file_key)).not.toBeNull();
    await env.DB.prepare("UPDATE print_jobs SET expires_at = ? WHERE id = ?").bind(1, id).run();

    const summary = await runCleanup(env, 2);
    const expired = await row(id);
    expect(summary.expiredJobs).toBe(1);
    expect(summary.deletedFiles).toBe(1);
    expect(expired.status).toBe("EXPIRED");
    expect(expired.file_deleted_at).toBe(2);
    expect(await env.FILES.get(expired.file_key)).toBeNull();
  });

  it("returns an abandoned claim to the queue and releases a stale printer lease", async () => {
    const sender = await createSender();
    const printer = await createPrinter();
    const id = await enqueue(sender);
    const claim = await api("/api/printer/claim", {
      method: "POST",
      headers: { Cookie: printer },
    });
    expect(claim.status).toBe(200);
    await env.DB.prepare("UPDATE print_jobs SET lease_expires_at = 1 WHERE id = ?").bind(id).run();
    await env.DB.prepare("UPDATE printer_lock SET lease_expires_at = 1 WHERE singleton = 1").run();

    const summary = await runCleanup(env, 2);
    const recovered = await row(id);
    const lock = await env.DB.prepare("SELECT token_hash FROM printer_lock WHERE singleton = 1")
      .first<{ token_hash: string | null }>();
    expect(summary.recoveredClaims).toBe(1);
    expect(summary.resetPrinterLeases).toBe(1);
    expect(recovered.status).toBe("QUEUED");
    expect(recovered.attempt_count).toBe(1);
    expect(lock?.token_hash).toBeNull();
  });

  it("stops retrying a claim after the third attempt", async () => {
    const sender = await createSender();
    const printer = await createPrinter();
    const id = await enqueue(sender);
    await api("/api/printer/claim", { method: "POST", headers: { Cookie: printer } });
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
    const id = await enqueue(sender);
    await api("/api/printer/claim", { method: "POST", headers: { Cookie: printer } });
    const printing = await api(`/api/printer/jobs/${id}/status`, {
      method: "POST",
      headers: { Cookie: printer, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "PRINTING" }),
    });
    expect(printing.status).toBe(200);
    await env.DB.prepare("UPDATE print_jobs SET lease_expires_at = 1 WHERE id = ?").bind(id).run();

    const summary = await runCleanup(env, 2);
    expect(summary.uncertainPrints).toBe(1);
    expect((await row(id)).status).toBe("UNCERTAIN");
  });
});
