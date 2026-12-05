import { afterEach, describe, expect, it, vi } from "vitest";
import { apiRequest, errorMessage, isNetworkError, type ApiError } from "./types";
afterEach(() => vi.unstubAllGlobals());
describe("device initialization recovery", () => {
  it("retries a job once after NO_DEVICE, preserving body and idempotency key", async () => {
    vi.stubGlobal("navigator", { maxTouchPoints: 5 });
    let jobs = 0;
    const fetchMock = vi.fn(async (path: string, init: RequestInit) => {
      if (path === "/api/device/init") { expect(JSON.parse(String(init.body))).toEqual({ touch_points: 5 }); return Response.json({ data: { initialized: true } }); }
      jobs++; return Response.json({ error: { code: "NO_DEVICE", message: "Missing cookie" } }, { status: 401 });
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(apiRequest("/api/jobs", { method: "POST", headers: { "Idempotency-Key": "same-attempt-key" }, body: '{"fileName":"test.pdf"}' })).rejects.toMatchObject({ code: "NO_DEVICE" });
    expect(jobs).toBe(2); expect(fetchMock).toHaveBeenCalledTimes(3);
    const calls = fetchMock.mock.calls.filter(([path]) => path === "/api/jobs");
    expect(calls[0][1].body).toBe(calls[1][1].body);
    expect(new Headers(calls[1][1].headers).get("Idempotency-Key")).toBe("same-attempt-key");
  });
  it("does not initialize a device when /api/me reports a blocked cookie", async () => {
    const mock = vi.fn(async () => Response.json({ error: { code: "NO_DEVICE" } }, { status: 401 })); vi.stubGlobal("fetch", mock);
    await expect(apiRequest("/api/me")).rejects.toMatchObject({ code: "NO_DEVICE" }); expect(mock).toHaveBeenCalledTimes(1);
  });
  it("classifies transport TypeError as transient network error", () => {
    const netErr = new TypeError("Failed to fetch");
    expect(isNetworkError(netErr)).toBe(true);
    expect(errorMessage(netErr)).toContain("Mất kết nối mạng");

    const serverErr = new Error("Phiên máy chủ đã hết hạn.") as ApiError;
    serverErr.status = 401;
    serverErr.code = "UNAUTHORIZED";
    expect(isNetworkError(serverErr)).toBe(false);
    expect(errorMessage(serverErr)).toBe("Phiên máy chủ đã hết hạn.");
  });
});
