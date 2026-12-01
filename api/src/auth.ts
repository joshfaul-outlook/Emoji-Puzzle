import type { HttpRequest } from "@azure/functions";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey, type JWTPayload } from "jose";

const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const authHeader = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i;

export type AdminOperation = "identity" | "puzzles.read" | "puzzles.write" | "feedback.read" | "player.read" | "daily.void" | "puzzles.suggest" | "preview";
export type AdminIdentity = { type: "user" | "application"; id: string; tenantId: string; name?: string; permissions: string[] };
export type AdminAuthResult = { status: "ok"; identity: AdminIdentity } | { status: "unauthenticated" | "forbidden" | "unavailable" };
export interface AdminConfig {
  tenantId: string;
  apiClientId: string;
  browserClientIds: string[];
  automationClientIds: string[];
  smokeClientIds: string[];
}

function ids(value: string | undefined): string[] {
  return (value ?? "").split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
}

export function adminConfig(): AdminConfig | null {
  const tenantId = (process.env.ADMIN_TENANT_ID ?? "").trim().toLowerCase();
  const apiClientId = (process.env.ADMIN_API_CLIENT_ID ?? "").trim().toLowerCase();
  const browserClientIds = ids(process.env.ADMIN_BROWSER_CLIENT_IDS);
  const automationClientIds = ids(process.env.ADMIN_AUTOMATION_CLIENT_IDS);
  const smokeClientIds = ids(process.env.ADMIN_SMOKE_CLIENT_IDS);
  if (!guid.test(tenantId) || !guid.test(apiClientId) || !browserClientIds.length
    || ![...browserClientIds, ...automationClientIds, ...smokeClientIds].every((id) => guid.test(id))) return null;
  // A client is either a browser or an application identity; a configuration
  // mistake must never broaden a principal's privileges.
  const all = [...browserClientIds, ...automationClientIds, ...smokeClientIds];
  if (new Set(all).size !== all.length) return null;
  return { tenantId, apiClientId, browserClientIds, automationClientIds, smokeClientIds };
}

function stringClaim(payload: JWTPayload, name: string): string | undefined {
  const value = payload[name];
  return typeof value === "string" ? value : undefined;
}

export class AdminKeyUnavailable extends Error {
  constructor() { super("Microsoft signing keys are unavailable"); }
}

/** Classify signing-key retrieval failures separately from an unknown kid.
 * Runtime supplies only the fixed Microsoft tenant resolver; tests can wrap
 * an injected resolver without adding a configurable key URL to production. */
export function wrapMicrosoftKeyResolver(resolver: JWTVerifyGetKey): JWTVerifyGetKey {
  return async (...args) => {
    try { return await resolver(...args); }
    catch (error) {
      const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
      if (code === "ERR_JWKS_NO_MATCHING_KEY" || code === "ERR_JOSE_NOT_SUPPORTED") throw error;
      throw new AdminKeyUnavailable();
    }
  };
}

/** Verifies a signed Entra API access token. Tests may pass a local JWK resolver;
 * production constructs its resolver exclusively from the configured tenant. */
export async function verifyAdminToken(token: string, config: AdminConfig, keyResolver: JWTVerifyGetKey): Promise<AdminAuthResult> {
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, keyResolver, {
      issuer: `https://login.microsoftonline.com/${config.tenantId}/v2.0`,
      audience: config.apiClientId,
      algorithms: ["RS256"],
      requiredClaims: ["iss", "aud", "exp", "iat", "tid", "oid", "azp", "ver"],
      clockTolerance: 0,
    }));
  } catch (error) {
    // A signing-key outage is not a valid credential, but is different from a
    // bad token so the caller can show a recoverable service error.
    if (error instanceof AdminKeyUnavailable) return { status: "unavailable" };
    return { status: "unauthenticated" };
  }
  const tenantId = stringClaim(payload, "tid")?.toLowerCase();
  const id = stringClaim(payload, "oid")?.toLowerCase();
  const clientId = stringClaim(payload, "azp")?.toLowerCase();
  if (tenantId !== config.tenantId.toLowerCase() || !id || !guid.test(id) || !clientId || !guid.test(clientId) || payload.ver !== "2.0") return { status: "unauthenticated" };
  const roles = Array.isArray(payload.roles) && payload.roles.every((role) => typeof role === "string") ? payload.roles as string[] : [];
  const scope = typeof payload.scp === "string" ? payload.scp.split(/\s+/).filter(Boolean) : [];
  const name = typeof payload.name === "string" && payload.name.length <= 256 ? payload.name : undefined;

  if (payload.idtyp !== "app" && config.browserClientIds.includes(clientId) && scope.includes("Admin.Access") && roles.includes("Emojizzle.Admin")) {
    return { status: "ok", identity: { type: "user", id, tenantId, ...(name ? { name } : {}), permissions: ["admin"] } };
  }
  // Entra's idtyp=app access-token optional claim must be enabled on the API
  // registration. Application roles and delegated scopes are separate.
  if (payload.idtyp === "app" && scope.length === 0) {
    if (config.automationClientIds.includes(clientId) && roles.includes("Emojizzle.Automation")) {
      return { status: "ok", identity: { type: "application", id, tenantId, ...(name ? { name } : {}), permissions: ["automation"] } };
    }
    if (config.smokeClientIds.includes(clientId) && roles.includes("Emojizzle.Smoke")) {
      return { status: "ok", identity: { type: "application", id, tenantId, ...(name ? { name } : {}), permissions: ["smoke"] } };
    }
  }
  return { status: "forbidden" };
}

let remoteKeys: { tenantId: string; resolver: JWTVerifyGetKey } | undefined;
function keyResolver(tenantId: string): JWTVerifyGetKey {
  if (!remoteKeys || remoteKeys.tenantId !== tenantId) {
    remoteKeys = { tenantId, resolver: wrapMicrosoftKeyResolver(createRemoteJWKSet(new URL(`https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`))) };
  }
  return remoteKeys.resolver;
}

export function originAllowed(request: HttpRequest) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const originUrl = new URL(origin);
    const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
    const requestUrl = new URL(request.url);
    const expectedHost = forwardedHost || requestUrl.host;
    const configuredOrigin = process.env.SITE_ORIGIN;
    return origin === configuredOrigin || originUrl.host === expectedHost || (originUrl.hostname === "localhost" && requestUrl.hostname === "localhost");
  } catch { return false; }
}

/** Admin bearer credentials are accepted only from configured browser origins.
 * Requests without an Origin header (for example a federated CI client) are
 * authenticated solely by their token and limited application role. */
export function adminOriginAllowed(request: HttpRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const allowed = [process.env.SITE_ORIGIN ?? "", ...(process.env.ADMIN_ALLOWED_ORIGINS ?? "").split(",")]
    .map((value) => value.trim()).filter(Boolean);
  return allowed.includes(origin);
}

export async function authenticateAdmin(request: HttpRequest): Promise<AdminAuthResult> {
  const header = request.headers.get("authorization") ?? "";
  const token = authHeader.exec(header)?.[1];
  if (!token) return { status: "unauthenticated" };
  const config = adminConfig();
  if (!config) return { status: "unavailable" };
  if (!adminOriginAllowed(request)) return { status: "forbidden" };
  const result = await verifyAdminToken(token, config, keyResolver(config.tenantId));
  if (result.status === "ok" && result.identity.type === "user" && request.method && !["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase()) && !request.headers.get("origin")) return { status: "forbidden" };
  return result;
}

export function permitsOperation(identity: AdminIdentity, operation: AdminOperation): boolean {
  if (identity.type === "user" && identity.permissions.includes("admin")) return true;
  if (identity.type !== "application") return false;
  if (identity.permissions.includes("smoke")) return ["identity", "puzzles.read"].includes(operation);
  return identity.permissions.includes("automation") && ["identity", "puzzles.read", "puzzles.write", "puzzles.suggest", "preview"].includes(operation);
}

export async function authorizeAdmin(request: HttpRequest, operation: AdminOperation): Promise<AdminAuthResult> {
  const result = await authenticateAdmin(request);
  if (result.status !== "ok") return result;
  return permitsOperation(result.identity, operation) ? result : { status: "forbidden" };
}
