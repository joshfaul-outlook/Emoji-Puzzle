#!/usr/bin/env node
// Provision only after an authorized directory administrator reviews the dry run.
// Object IDs, application IDs and redirect URLs are public configuration, not credentials.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const manifest = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));
const options = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
  if (!match) throw new Error(`Invalid argument: ${arg}`);
  return [match[1], match[2] ?? true];
}));
const valid = new Set(["tenant-id", "admin-object-id", "apply"]);
for (const key of Object.keys(options)) if (!valid.has(key)) throw new Error(`Unknown option: --${key}`);
const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
for (const key of ["tenant-id", "admin-object-id"]) {
  if (typeof options[key] !== "string" || !guid.test(options[key])) {
    throw new Error(`Supply --${key}=<directory GUID>. No directory changes have been made.`);
  }
}
if (options.apply !== undefined && options.apply !== true) throw new Error("--apply takes no value");

if (!options.apply) {
  console.log(JSON.stringify({
    mode: "dry-run",
    tenantId: options["tenant-id"],
    adminObjectId: options["admin-object-id"],
    api: manifest.apiName,
    scope: manifest.scope.value,
    roles: manifest.roles.map(({ value, allowedMemberTypes }) => ({ value, allowedMemberTypes })),
    clients: manifest.clients,
    smoke: manifest.smoke,
    apply: "Repeat with --apply after reviewing identities, redirects, roles and directory permissions.",
  }, null, 2));
  process.exit(0);
}

const graphRoot = "https://graph.microsoft.com/v1.0";
function command(args) {
  try {
    return execFileSync("az", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 8 * 1024 * 1024 }).trim();
  } catch (error) {
    // Graph errors are useful for the operator; never log CLI environment variables or tokens.
    const detail = String(error.stderr || error.message).slice(0, 2000);
    throw new Error(`Azure CLI failed: ${detail}`);
  }
}
function graph(method, path, body) {
  const url = path.startsWith("https://") ? path : `${graphRoot}${path}`;
  const args = ["rest", "--method", method, "--url", url, "--output", "json", "--only-show-errors"];
  if (body !== undefined) args.push("--headers", "Content-Type=application/json", "--body", JSON.stringify(body));
  const result = command(args);
  return result ? JSON.parse(result) : undefined;
}
function list(path) {
  let next = path;
  const result = [];
  while (next) {
    const page = graph("GET", next);
    result.push(...(page.value ?? []));
    next = page["@odata.nextLink"];
  }
  return result;
}
function filterUrl(collection, filter) {
  const query = new URLSearchParams({ "$filter": filter });
  return `/${collection}?${query}`;
}
function quoted(value) { return `'${value.replaceAll("'", "''")}'`; }
function findMarkedApplication(name) {
  const matches = list(filterUrl("applications", `displayName eq ${quoted(name)}`));
  if (matches.length > 1 || (matches.length === 1 && !(matches[0].tags ?? []).includes(manifest.marker))) {
    throw new Error(`Conflicting or unowned application named "${name}"; resolve manually before retrying.`);
  }
  if (matches.length) {
    if (matches[0].signInAudience !== "AzureADMyOrg") throw new Error(`Unexpected sign-in audience for ${name}`);
    return matches[0];
  }
  return undefined;
}
function ensureMarkedApplication(name) {
  return findMarkedApplication(name) ?? graph("POST", "/applications", { displayName: name, signInAudience: "AzureADMyOrg", tags: [manifest.marker] });
}
function ensureServicePrincipal(app) {
  const matches = list(filterUrl("servicePrincipals", `appId eq ${quoted(app.appId)}`));
  if (matches.length > 1) throw new Error(`Multiple service principals for ${app.displayName}`);
  return matches[0] ?? graph("POST", "/servicePrincipals", { appId: app.appId });
}
function mergeById(existing, desired, label) {
  const output = [...(existing ?? [])];
  for (const item of desired) {
    const byId = output.findIndex((v) => v.id === item.id);
    const byValue = output.find((v) => v.value === item.value && v.id !== item.id);
    if (byValue) throw new Error(`Conflicting ${label} value ${item.value}`);
    if (byId >= 0) {
      if (output[byId].value !== item.value) throw new Error(`Conflicting ${label} ID ${item.id}`);
      output[byId] = { ...output[byId], ...item };
    } else output.push(item);
  }
  return output;
}
function ensureAssignment(principalId, resourceId, roleId, kind) {
  const path = kind === "user" ? `/users/${principalId}/appRoleAssignments` : `/servicePrincipals/${principalId}/appRoleAssignments`;
  const assignments = list(path);
  if (!assignments.some((a) => a.resourceId === resourceId && a.appRoleId === roleId)) {
    graph("POST", path, { principalId, resourceId, appRoleId: roleId });
  }
}

const account = JSON.parse(command(["account", "show", "--output", "json", "--only-show-errors"]));
if (account.tenantId.toLowerCase() !== options["tenant-id"].toLowerCase()) {
  throw new Error("Active Azure tenant does not match --tenant-id; select the correct tenant and retry.");
}
const administrator = graph("GET", `/users/${options["admin-object-id"]}?$select=id,accountEnabled,userPrincipalName`);
if (!administrator || administrator.accountEnabled !== true) throw new Error("Initial administrator must be an enabled user in the specified directory.");
// Detect collisions before creating anything, while retaining retryability if a later API request fails.
for (const name of [manifest.apiName, ...manifest.clients.map((client) => client.name), manifest.smoke.name]) {
  findMarkedApplication(name);
}
console.log(`Applying shared admin registration in tenant ${account.tenantId} for verified directory object ${administrator.id}.`);

const api = ensureMarkedApplication(manifest.apiName);
const clients = manifest.clients.map((spec) => {
  const app = ensureMarkedApplication(spec.name);
  const current = graph("GET", `/applications/${app.id}`);
  const unexpected = (current.spa?.redirectUris ?? []).filter((uri) => !spec.redirectUris.includes(uri));
  if (unexpected.length) throw new Error(`Unexpected redirect URI for ${spec.name}; review and remove it manually.`);
  graph("PATCH", `/applications/${app.id}`, { spa: { redirectUris: spec.redirectUris } });
  return { ...spec, app };
});
const smoke = ensureMarkedApplication(manifest.smoke.name);
const apiCurrent = graph("GET", `/applications/${api.id}`);
const roleDefs = manifest.roles.map((role) => ({
  ...role, displayName: role.value, description: `Shared admin permission: ${role.value}`, isEnabled: true,
}));
const scope = {
  ...manifest.scope,
  type: "User", isEnabled: true,
  adminConsentDisplayName: "Access shared project administration",
  adminConsentDescription: "Allow the app to call the shared administration APIs as the signed-in user.",
  userConsentDisplayName: "Access shared project administration",
  userConsentDescription: "Allow the app to call the shared administration APIs as you.",
};
const accessClaims = [...(apiCurrent.optionalClaims?.accessToken ?? [])];
if (!accessClaims.some((claim) => claim.name === "idtyp")) accessClaims.push({ name: "idtyp", essential: false, additionalProperties: [] });
graph("PATCH", `/applications/${api.id}`, {
  identifierUris: [...new Set([...(apiCurrent.identifierUris ?? []), `api://${api.appId}`])],
  appRoles: mergeById(apiCurrent.appRoles, roleDefs, "role"),
  api: {
    ...(apiCurrent.api ?? {}),
    requestedAccessTokenVersion: 2,
    oauth2PermissionScopes: mergeById(apiCurrent.api?.oauth2PermissionScopes, [scope], "scope"),
  },
  optionalClaims: { ...(apiCurrent.optionalClaims ?? {}), accessToken: accessClaims },
});
// Graph checks delegatedPermissionIds against scopes already persisted on the
// resource. It rejects a preauthorization for a scope created in the same PATCH.
// Read after writing so retries safely preserve previously registered clients.
const apiWithScope = graph("GET", `/applications/${api.id}`);
if (!(apiWithScope.api?.oauth2PermissionScopes ?? []).some((item) => item.id === scope.id && item.value === scope.value && item.isEnabled)) {
  throw new Error("The delegated scope is not yet visible after registration; allow Entra propagation, then retry.");
}
const preauthorized = [...(apiWithScope.api?.preAuthorizedApplications ?? [])];
for (const { app } of clients) {
  const found = preauthorized.find((entry) => entry.appId === app.appId);
  if (found) found.delegatedPermissionIds = [...new Set([...(found.delegatedPermissionIds ?? []), scope.id])];
  else preauthorized.push({ appId: app.appId, delegatedPermissionIds: [scope.id] });
}
graph("PATCH", `/applications/${api.id}`, { api: { ...(apiWithScope.api ?? {}), preAuthorizedApplications: preauthorized } });
const resource = ensureServicePrincipal(api);
for (const { app } of clients) {
  const current = graph("GET", `/applications/${app.id}`);
  const required = [...(current.requiredResourceAccess ?? [])];
  let target = required.find((entry) => entry.resourceAppId === api.appId);
  if (!target) { target = { resourceAppId: api.appId, resourceAccess: [] }; required.push(target); }
  if (!target.resourceAccess.some((entry) => entry.id === scope.id && entry.type === "Scope")) {
    target.resourceAccess.push({ id: scope.id, type: "Scope" });
  }
  graph("PATCH", `/applications/${app.id}`, { requiredResourceAccess: required });
  ensureServicePrincipal(app);
}
for (const role of manifest.roles.filter((r) => r.allowedMemberTypes.includes("User"))) {
  ensureAssignment(administrator.id, resource.id, role.id, "user");
}
const smokePrincipal = ensureServicePrincipal(smoke);
const role = manifest.roles.find((r) => r.value === "Emojizzle.Smoke");
const smokeCurrent = graph("GET", `/applications/${smoke.id}`);
const smokeRequired = [...(smokeCurrent.requiredResourceAccess ?? [])];
let smokeTarget = smokeRequired.find((entry) => entry.resourceAppId === api.appId);
if (!smokeTarget) { smokeTarget = { resourceAppId: api.appId, resourceAccess: [] }; smokeRequired.push(smokeTarget); }
if (!smokeTarget.resourceAccess.some((entry) => entry.id === role.id && entry.type === "Role")) {
  smokeTarget.resourceAccess.push({ id: role.id, type: "Role" });
}
graph("PATCH", `/applications/${smoke.id}`, { requiredResourceAccess: smokeRequired });
ensureAssignment(smokePrincipal.id, resource.id, role.id, "servicePrincipal");
const federation = list(`/applications/${smoke.id}/federatedIdentityCredentials`);
const existingFederation = federation.find((item) => item.name === manifest.smoke.federationName);
const desiredFederation = {
  name: manifest.smoke.federationName, issuer: manifest.smoke.issuer,
  subject: manifest.smoke.subject, audiences: manifest.smoke.audiences,
};
if (existingFederation) {
  if (existingFederation.issuer !== desiredFederation.issuer ||
      existingFederation.subject !== desiredFederation.subject ||
      JSON.stringify(existingFederation.audiences) !== JSON.stringify(desiredFederation.audiences)) {
    throw new Error("Existing GitHub federation credential differs from the approved production subject; resolve manually.");
  }
} else {
  graph("POST", `/applications/${smoke.id}/federatedIdentityCredentials`, desiredFederation);
}
console.log(JSON.stringify({
  tenantId: account.tenantId, apiClientId: api.appId,
  browserClientIds: Object.fromEntries(clients.map((client) => [client.project, client.app.appId])),
  emojizzleSmokeClientId: smoke.appId,
  note: "All values are public identifiers. Configure the application and GitHub variables before release.",
}, null, 2));
