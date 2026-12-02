import { errorResponse, securityHeaders } from "./http";
import { handleApi } from "./api";
import scheduleCleanup from "./cron";
import type { Env } from "./types";
import { validPairSecret } from "./pair-codes";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!validPairSecret(env.PAIR_CODE_SECRET)) return errorResponse("CONFIGURATION_ERROR", "PAIR_CODE_SECRET phải có ít nhất 32 ký tự.", 503);
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env);
      } catch {
        console.error(JSON.stringify({ level: "error", code: "INTERNAL_ERROR" }));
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
    scheduleCleanup(controller, env, ctx);
  },
};
