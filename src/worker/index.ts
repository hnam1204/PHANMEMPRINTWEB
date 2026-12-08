import { errorResponse, securityHeaders } from "./http";
import { handleApi, validateApiRequest } from "./api";
import { runScheduledCleanup } from "./cron";
import { connectPostgres } from "./postgres";
import { requireAdmin } from "./access";
import type { Env } from "./types";
import { validPairSecret } from "./pair-codes";

export { PrintHub } from "./hub";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (!validPairSecret(env.PAIR_CODE_SECRET)) return errorResponse("CONFIGURATION_ERROR", "PAIR_CODE_SECRET phải có ít nhất 32 ký tự.", 503);
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      const invalidRequest = validateApiRequest(request);
      if (invalidRequest) return invalidRequest;
      if (env.ENVIRONMENT === "development" && env.D1_TEST_MODE === "true") {
        try {
          return await handleApi(request, env, ctx);
        } catch {
          console.error(JSON.stringify({ level: "error", code: "INTERNAL_ERROR" }));
          return errorResponse("INTERNAL_ERROR", "Đã xảy ra lỗi máy chủ.", 500);
        }
      }
      const connectionString = env.ENVIRONMENT === "development"
        ? env.DATABASE_URL ?? env.HYPERDRIVE?.connectionString
        : env.HYPERDRIVE?.connectionString;
      if (!connectionString) return errorResponse("CONFIGURATION_ERROR", "Thiếu cấu hình kết nối cơ sở dữ liệu.", 503);
      if (url.pathname === "/api/health" && request.method === "GET" && url.searchParams.get("ready") !== "1") {
        return handleApi(request, env);
      }
      let adminAuth: string | undefined;
      if (url.pathname.startsWith("/api/admin/")) {
        const admin = await requireAdmin(request, env);
        if (admin instanceof Response) return admin;
        adminAuth = admin;
      }
      let database: Awaited<ReturnType<typeof connectPostgres>> | undefined;
      try {
        database = await connectPostgres(connectionString);
        const response = await handleApi(request, { ...env, DB: database, ADMIN_AUTH: adminAuth }, ctx);
        ctx.waitUntil(database.close());
        return response;
      } catch (error) {
        if (database) ctx.waitUntil(database.close().catch(() => undefined));
        const sqlState = (error as { code?: string })?.code;
        console.error(JSON.stringify({ level: "error", code: "INTERNAL_ERROR", sqlState }));
        return errorResponse("INTERNAL_ERROR", "Đã xảy ra lỗi máy chủ.", 500);
      }
    }

    const assetResponse = await env.ASSETS.fetch(request);
    const headers = new Headers(assetResponse.headers);
    for (const [name, value] of Object.entries(securityHeaders)) headers.set(name, value);
    return new Response(assetResponse.body, { status: assetResponse.status, headers });
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (!validPairSecret(env.PAIR_CODE_SECRET)) throw new Error("Invalid pairing configuration");
    const connectionString = env.ENVIRONMENT === "development"
      ? env.DATABASE_URL ?? env.HYPERDRIVE?.connectionString
      : env.HYPERDRIVE?.connectionString;
    if (!connectionString) throw new Error("Missing database connection configuration");
    const database = await connectPostgres(connectionString);
    ctx.waitUntil(runScheduledCleanup(controller, { ...env, DB: database }).finally(() => database.close()));
  },
};
