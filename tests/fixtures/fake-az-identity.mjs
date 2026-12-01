#!/usr/bin/env node
import { readFileSync, writeFileSync, writeSync } from "node:fs";
const statePath = process.env.FAKE_AZ_STATE;
const state = JSON.parse(readFileSync(statePath, "utf8"));
const args = process.argv.slice(2);
function save() { writeFileSync(statePath, JSON.stringify(state)); }
function output(value) { if (value !== undefined) writeSync(1, JSON.stringify(value)); }
function guid() { return `00000000-0000-4000-8000-${String(++state.sequence).padStart(12, "0")}`; }
if (args[0] === "account" && args[1] === "show") { output({ tenantId: state.tenant }); process.exit(0); }
if (args[0] !== "rest") throw new Error("Unexpected command");
const method = args[args.indexOf("--method") + 1];
const url = new URL(args[args.indexOf("--url") + 1]);
const path = url.pathname.replace(/^\/v1\.0/, "");
const bodyIndex = args.indexOf("--body");
const body = bodyIndex < 0 ? undefined : JSON.parse(args[bodyIndex + 1]);
const parts = path.split("/").filter(Boolean);
function listed(values) { output({ value: values }); }
if (method === "GET" && parts[0] === "users" && parts.length === 2) { output({ id: parts[1], accountEnabled: true }); process.exit(0); }
if (method === "GET" && parts.length === 1 && ["applications", "servicePrincipals"].includes(parts[0])) {
  const filter = url.searchParams.get("$filter") || "";
  const match = /^(displayName|appId) eq '(.*)'$/.exec(filter);
  if (!match) throw new Error(`Unexpected filter ${filter}`);
  listed(state[parts[0]].filter((entry) => entry[match[1]] === match[2].replaceAll("''", "'")));
  process.exit(0);
}
if (method === "POST" && parts.length === 1 && parts[0] === "applications") {
  const app = { id: guid(), appId: guid(), appRoles: [], api: {}, optionalClaims: {}, requiredResourceAccess: [], ...body };
  state.applications.push(app); save(); output(app); process.exit(0);
}
if (method === "POST" && parts.length === 1 && parts[0] === "servicePrincipals") {
  const principal = { id: guid(), appId: body.appId };
  state.servicePrincipals.push(principal); save(); output(principal); process.exit(0);
}
if (parts[0] === "applications" && parts.length === 2) {
  const app = state.applications.find((entry) => entry.id === parts[1]);
  if (!app) throw new Error(`Missing app ${parts[1]}`);
  if (method === "GET") output(app);
  else if (method === "PATCH") {
    // Microsoft Graph requires scopes to exist before a separate preauthorization update.
    const existingScopeIds = new Set((app.api?.oauth2PermissionScopes ?? []).map((scope) => scope.id));
    for (const entry of body.api?.preAuthorizedApplications ?? []) {
      for (const scope of entry.delegatedPermissionIds ?? []) {
        if (!existingScopeIds.has(scope)) throw new Error("preauthorized scope must already exist");
      }
    }
    Object.assign(app, body); save();
  }
  else throw new Error("Unexpected application method");
  process.exit(0);
}
if (parts[0] === "applications" && parts[2] === "federatedIdentityCredentials") {
  if (method === "GET") listed(state.federation.filter((entry) => entry.applicationId === parts[1]));
  else if (method === "POST") { state.federation.push({ ...body, applicationId: parts[1] }); save(); output(body); }
  else throw new Error("Unexpected federation method");
  process.exit(0);
}
if (["users", "servicePrincipals"].includes(parts[0]) && parts[2] === "appRoleAssignments") {
  if (method === "GET") listed(state.assignments.filter((entry) => entry.principalId === parts[1]));
  else if (method === "POST") { state.assignments.push(body); save(); output(body); }
  else throw new Error("Unexpected assignment method");
  process.exit(0);
}
throw new Error(`Unexpected Graph operation ${method} ${path}`);
