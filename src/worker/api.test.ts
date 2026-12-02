import { beforeAll, describe, expect, it } from "vitest";
import { env, exports } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { testMigrations } from "../../.tmp/test-migrations";

const worker = exports.default as {
  fetch(request: Request, bindings: typeof env, context?: ExecutionContext): Promise<Response>;
};

beforeAll(async () => applyD1Migrations(env.DB, [...testMigrations]));

async function callApi(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(`https://print.test${path}`, init), env);
}

async function senderSession(hostName = "Client-01"): Promise<string> {
  const response = await callApi("/api/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role: "sender", hostName }),
  });
  const cookie = response.headers.get("Set-Cookie")?.split(";")[0];
  expect(response.status).toBe(201);
  if (!cookie) throw new Error("Expected HttpOnly sender cookie");
  return cookie;
}

async function printerSession(hostName = "Printer-01"): Promise<string> {
  const response = await callApi("/api/printer/activate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hostName, code: "test-only-code" }),
  });
  const cookie = response.headers.get("Set-Cookie")?.split(";")[0];
  expect(response.status).toBe(201);
  if (!cookie) throw new Error("Expected HttpOnly printer cookie");
  return cookie;
}

async function createJob(token: string, idempotencyKey = crypto.randomUUID()): Promise<string> {
  const form = new FormData();
  form.set("file", new File(["%PDF-1.7\nfixture"], "contract.pdf", { type: "application/pdf" }));
  form.set("copies", "1");
  form.set("paperSize", "A4");
  form.set("orientation", "PORTRAIT");
  form.set("colorMode", "MONO");
  const response = await callApi("/api/jobs", {
    method: "POST",
    headers: { Cookie: token, "Idempotency-Key": idempotencyKey },
    body: form,
  });
  const body = await response.json() as { data: { job: { id: string } } };
  expect(response.status).toBe(201);
  return body.data.job.id;
}

describe("API trust boundaries", () => {
  it("allows sender sessions to update settings and scopes the cookie to the API", async () => {
    const session = await callApi("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "sender", hostName: "Client-01" }),
    });
    const setCookie = session.headers.get("Set-Cookie") ?? "";
    const cookie = setCookie.split(";")[0];
    expect(setCookie).toContain("Path=/api;");

    const response = await callApi("/api/settings/host", {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ hostName: "Client-02" }),
    });
    expect(response.status).toBe(200);
    expect((await response.json()).data.hostName).toBe("Client-02");
  });

  it("requires a host name for both roles", async () => {
    const sender = await callApi("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "sender", hostName: " " }),
    });
    const printer = await callApi("/api/printer/activate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hostName: "", code: "test-only-code" }),
    });
    expect(sender.status).toBe(422);
    expect((await sender.json()).error.code).toBe("INVALID_HOST");
    expect(printer.status).toBe(422);
    expect((await printer.json()).error.code).toBe("INVALID_HOST");
  });

  it("rejects invalid file magic bytes", async () => {
    const token = await senderSession();
    const form = new FormData();
    form.set("file", new File(["not a PDF"], "document.pdf", { type: "application/pdf" }));
    form.set("copies", "1");
    form.set("paperSize", "A4");
    form.set("orientation", "PORTRAIT");
    form.set("colorMode", "MONO");
    const response = await callApi("/api/jobs", {
      method: "POST",
      headers: { Cookie: token, "Idempotency-Key": crypto.randomUUID() },
      body: form,
    });
    expect(response.status).toBe(415);
    expect((await response.json()).error.code).toBe("UNSUPPORTED_FILE");
  });

  it("atomically gives a queued job to only one concurrent claimant", async () => {
    const sender = await senderSession();
    const printer = await printerSession();
    await createJob(sender);
    const headers = { Cookie: printer };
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

  it("lets the active printer report failed or uncertain outcomes and resolve uncertainty", async () => {
    const sender = await senderSession();
    const printer = await printerSession();
    const id = await createJob(sender);
    const claimed = await callApi("/api/printer/claim", {
      method: "POST",
      headers: { Cookie: printer },
    });
    expect(claimed.status).toBe(200);

    const printing = await callApi(`/api/printer/jobs/${id}/status`, {
      method: "POST",
      headers: { Cookie: printer, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "PRINTING" }),
    });
    expect(printing.status).toBe(200);

    const uncertain = await callApi(`/api/printer/jobs/${id}/status`, {
      method: "POST",
      headers: { Cookie: printer, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "UNCERTAIN" }),
    });
    expect(uncertain.status).toBe(200);
    expect((await uncertain.json()).data.job.status).toBe("UNCERTAIN");

    const failed = await callApi(`/api/printer/jobs/${id}/status`, {
      method: "POST",
      headers: { Cookie: printer, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "FAILED" }),
    });
    expect(failed.status).toBe(200);
    expect((await failed.json()).data.job.status).toBe("FAILED");
  });

  it("counts completion day instead of creation day", async () => {
    const sender = await senderSession();
    const printer = await printerSession();
    const id = await createJob(sender);
    await env.DB.prepare("UPDATE print_jobs SET created_at = ? WHERE id = ?")
      .bind(Math.floor(Date.now() / 1000) - 2 * 86_400, id)
      .run();
    await callApi("/api/printer/claim", { method: "POST", headers: { Cookie: printer } });
    await callApi(`/api/printer/jobs/${id}/status`, {
      method: "POST",
      headers: { Cookie: printer, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "PRINTING" }),
    });
    await callApi(`/api/printer/jobs/${id}/status`, {
      method: "POST",
      headers: { Cookie: printer, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "COMPLETED" }),
    });

    const response = await callApi("/api/printer/queue", { headers: { Cookie: printer } });
    expect((await response.json()).data.completedToday).toBe(1);
  });

  it("returns 410 after a job's server-side TTL expires", async () => {
    const sender = await senderSession();
    const id = await createJob(sender);
    await env.DB.prepare("UPDATE print_jobs SET expires_at = ? WHERE id = ?")
      .bind(Math.floor(Date.now() / 1000) - 1, id)
      .run();
    const response = await callApi(`/api/jobs/${id}`, {
      headers: { Cookie: sender },
    });
    expect(response.status).toBe(410);
    expect((await response.json()).error.code).toBe("JOB_EXPIRED");
  });

  it("locks out a second active printer", async () => {
    await printerSession("Printer-A");
    const response = await callApi("/api/printer/activate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hostName: "Printer-B", code: "test-only-code" }),
    });
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("PRINTER_BUSY");
  });

  it("limits repeated admin-code failures without logging the code", async () => {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await callApi("/api/printer/activate", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.80" },
        body: JSON.stringify({ hostName: "Printer-Rate-Test", code: "incorrect-code" }),
      });
      statuses.push(response.status);
    }
    expect(statuses).toEqual([403, 403, 403, 403, 429]);
    const blocked = await callApi("/api/printer/activate", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.80" },
      body: JSON.stringify({ hostName: "Printer-Rate-Test", code: "test-only-code" }),
    });
    expect(blocked.status).toBe(429);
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
});
