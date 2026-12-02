import { errorResponse, jsonResponse, readJsonObject } from "./http";
import { cookieValue, hashToken, newId, newOpaqueToken, normalizeHostName, sessionCookie } from "./security";
import { SENDER_SESSION_TTL_SECONDS, type Env, type SenderPrincipal, type SenderSessionRow } from "./types";

export async function createSenderSession(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const body = await readJsonObject(request);
  if (!body || body.role !== "sender") {
    return errorResponse("INVALID_REQUEST", "Thông tin phiên gửi không hợp lệ.", 400);
  }

  const hostName = normalizeHostName(body.hostName);
  if (!hostName) return errorResponse("INVALID_HOST", "Tên máy là bắt buộc.", 422);

  const token = newOpaqueToken();
  const tokenHash = await hashToken(token);
  const sessionId = newId();
  const expiresAt = now + SENDER_SESSION_TTL_SECONDS;
  await env.DB.prepare(
    "INSERT INTO sender_sessions (id, token_hash, host_name, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
  ).bind(sessionId, tokenHash, hostName, now, expiresAt).run();

  const response = jsonResponse({ hostName, expiresAt }, 201);
  response.headers.append("Set-Cookie", sessionCookie("sender_session", token, request, SENDER_SESSION_TTL_SECONDS));
  return response;
}

export async function authenticateSender(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<SenderPrincipal | null> {
  const token = cookieValue(request, "sender_session");
  if (!token) return null;
  const tokenHash = await hashToken(token);
  const session = await env.DB.prepare(
    "SELECT id, token_hash, host_name, created_at, expires_at FROM sender_sessions WHERE token_hash = ? AND expires_at > ? LIMIT 1",
  ).bind(tokenHash, now).first<SenderSessionRow>();
  if (!session) return null;
  return { id: session.id, hostName: session.host_name };
}

export async function updateSenderHostName(
  env: Env,
  principal: SenderPrincipal,
  value: unknown,
  now = Math.floor(Date.now() / 1000),
): Promise<Response> {
  const hostName = normalizeHostName(value);
  if (!hostName) return errorResponse("INVALID_HOST", "Tên máy là bắt buộc.", 422);
  const updated = await env.DB.prepare(
    "UPDATE sender_sessions SET host_name = ? WHERE id = ? AND expires_at > ? RETURNING id",
  ).bind(hostName, principal.id, now).first<{ id: string }>();
  if (!updated) return errorResponse("UNAUTHORIZED", "Phiên gửi đã hết hạn.", 401);
  await env.DB.prepare("UPDATE print_jobs SET host_name = ? WHERE sender_session_id = ? AND status = 'QUEUED'")
    .bind(hostName, principal.id)
    .run();
  return jsonResponse({ hostName });
}
