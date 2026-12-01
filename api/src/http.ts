import type { HttpRequest, HttpResponseInit } from "@azure/functions";
import { authorizeAdmin, originAllowed, type AdminAuthResult, type AdminOperation } from "./auth.js";

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): HttpResponseInit {
  return { status, jsonBody: body, headers: { "cache-control": "no-store", ...headers } };
}

export function requireOrigin(request: HttpRequest) {
  return originAllowed(request) ? null : json({ error: "Origin not allowed" }, 403);
}

export function adminErrorCode(status: "unauthenticated" | "forbidden" | "unavailable") {
  return status === "unavailable" ? "ADMIN_AUTH_UNAVAILABLE" : status === "forbidden" ? "ADMIN_ACCESS_DENIED" : "ADMIN_AUTH_REQUIRED";
}

export function adminDenial(result: AdminAuthResult): HttpResponseInit | null {
  if (result.status === "ok") return null;
  const code = adminErrorCode(result.status);
  if (result.status === "unavailable") return json({ error: "Admin sign-in is unavailable", code }, 503);
  if (result.status === "forbidden") return json({ error: "Admin access is not allowed", code }, 403);
  return json({ error: "Authentication required", code }, 401);
}

export async function requireAdmin(request: HttpRequest, operation: AdminOperation) {
  return adminDenial(await authorizeAdmin(request, operation));
}

export async function body<T>(request: HttpRequest) {
  return await request.json().catch(() => null) as T | null;
}
