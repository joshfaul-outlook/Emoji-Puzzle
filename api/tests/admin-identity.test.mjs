import assert from "node:assert/strict";
import test from "node:test";
import { SignJWT, createLocalJWKSet, errors, exportJWK, generateKeyPair } from "jose";
import { adminConfig, adminOriginAllowed, authenticateAdmin, authorizeAdmin, permitsOperation, verifyAdminToken, wrapMicrosoftKeyResolver } from "../src/auth.ts";

const tenantId = "11111111-1111-4111-8111-111111111111";
const apiClientId = "22222222-2222-4222-8222-222222222222";
const browser = "33333333-3333-4333-8333-333333333333";
const smoke = "44444444-4444-4444-8444-444444444444";
const automation = "55555555-5555-4555-8555-555555555555";
const objectId = "66666666-6666-4666-8666-666666666666";
const config = { tenantId, apiClientId, browserClientIds: [browser], smokeClientIds: [smoke], automationClientIds: [automation] };
const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
const publicJwk = { ...await exportJWK(publicKey), kid: "test-key", alg: "RS256", use: "sig" };
const keyResolver = createLocalJWKSet({ keys: [publicJwk] });
const now = Math.floor(Date.now() / 1000);
const standard = { iss: `https://login.microsoftonline.com/${tenantId}/v2.0`, aud: apiClientId, tid: tenantId, oid: objectId, azp: browser, ver: "2.0", iat: now, exp: now + 3600, scp: "Admin.Access", roles: ["Emojizzle.Admin"], name: "Administrator" };
async function token(changes = {}, signingKey = privateKey) {
  return new SignJWT({ ...standard, ...changes }).setProtectedHeader({ alg: "RS256", kid: "test-key", typ: "JWT" }).sign(signingKey);
}
async function result(changes) { return verifyAdminToken(await token(changes), config, keyResolver); }

test("accepts only the authorized tenant's delegated admin access token", async () => {
  const valid = await result({});
  assert.equal(valid.status, "ok");
  assert.equal(valid.identity.type, "user");
  assert.equal(valid.identity.id, objectId);
  for (const change of [
    { iss: "https://login.microsoftonline.com/other/v2.0" },
    { aud: "77777777-7777-4777-8777-777777777777" },
    { tid: "77777777-7777-4777-8777-777777777777" },
    { exp: now - 1 }, { nbf: now + 3600 }, { ver: "1.0" },
    { oid: "not-a-guid" }, { azp: "not-a-guid" },
  ]) assert.equal((await result(change)).status, "unauthenticated", JSON.stringify(change));
  for (const change of [
    { azp: "77777777-7777-4777-8777-777777777777" },
    { roles: ["Drawsomeone.Admin"] }, { roles: [] }, { scp: "Other.Scope" }, { scp: undefined },
  ]) assert.equal((await result(change)).status, "forbidden", JSON.stringify(change));
  const differentKeys = await generateKeyPair("RS256");
  assert.equal((await verifyAdminToken(await token({}, differentKeys.privateKey), config, keyResolver)).status, "unauthenticated");
  assert.equal((await verifyAdminToken("not.a.valid-token", config, keyResolver)).status, "unauthenticated");
});

test("distinguishes narrowly scoped federated machines from human administrators", async () => {
  const machine = await result({ azp: smoke, idtyp: "app", scp: undefined, roles: ["Emojizzle.Smoke"] });
  assert.equal(machine.status, "ok");
  assert.equal(machine.identity.type, "application");
  assert.equal(permitsOperation(machine.identity, "identity"), true);
  for (const operation of ["puzzles.write", "daily.void", "puzzles.suggest", "player.read", "feedback.read"]) assert.equal(permitsOperation(machine.identity, operation), false, operation);
  assert.equal((await result({ azp: smoke, idtyp: "app", scp: undefined, roles: ["Emojizzle.Admin"] })).status, "forbidden");
  assert.equal((await result({ azp: smoke, idtyp: "app", scp: "Admin.Access", roles: ["Emojizzle.Smoke"] })).status, "forbidden");
  assert.equal((await result({ azp: browser, idtyp: "app", scp: undefined, roles: ["Emojizzle.Admin"] })).status, "forbidden");
  assert.equal((await result({ azp: automation, idtyp: "app", scp: undefined, roles: ["Emojizzle.Automation"] })).status, "ok");
});

test("fails closed for forged platform headers, old cookies and invalid configuration", async () => {
  const request = (headers) => ({ url: "https://emojizzle.com/api/admin/identity", headers: new Headers(headers) });
  assert.equal((await authenticateAdmin(request({ "x-ms-client-principal": "eyJ1c2VyUm9sZXMiOlsiYWRtaW4iXX0=" }))).status, "unauthenticated");
  assert.equal((await authenticateAdmin(request({ cookie: "emoji_admin_session=legacy" }))).status, "unauthenticated");
  const keys = ["ADMIN_TENANT_ID", "ADMIN_API_CLIENT_ID", "ADMIN_BROWSER_CLIENT_IDS", "ADMIN_SMOKE_CLIENT_IDS", "ADMIN_AUTOMATION_CLIENT_IDS"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    Object.assign(process.env, { ADMIN_TENANT_ID: tenantId, ADMIN_API_CLIENT_ID: apiClientId, ADMIN_BROWSER_CLIENT_IDS: browser, ADMIN_SMOKE_CLIENT_IDS: smoke, ADMIN_AUTOMATION_CLIENT_IDS: automation });
    assert.ok(adminConfig());
    process.env.ADMIN_SMOKE_CLIENT_IDS = browser;
    assert.equal(adminConfig(), null, "a browser client cannot also be an app-only smoke identity");
    process.env.ADMIN_TENANT_ID = "invalid";
    assert.equal(adminConfig(), null);
  } finally {
    for (const key of keys) if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
  }
});

test("restricts bearer requests to explicitly allowed browser origins", () => {
  const oldSite = process.env.SITE_ORIGIN;
  const oldAllowed = process.env.ADMIN_ALLOWED_ORIGINS;
  try {
    process.env.SITE_ORIGIN = "https://emojizzle.com";
    process.env.ADMIN_ALLOWED_ORIGINS = "https://www.emojizzle.com";
    const request = (origin) => ({ headers: new Headers(origin ? { origin } : {}) });
    assert.equal(adminOriginAllowed(request("https://emojizzle.com")), true);
    assert.equal(adminOriginAllowed(request("https://www.emojizzle.com")), true);
    assert.equal(adminOriginAllowed(request("https://attacker.example")), false);
    assert.equal(adminOriginAllowed(request()), true, "application clients may omit browser Origin");
  } finally {
    if (oldSite === undefined) delete process.env.SITE_ORIGIN; else process.env.SITE_ORIGIN = oldSite;
    if (oldAllowed === undefined) delete process.env.ADMIN_ALLOWED_ORIGINS; else process.env.ADMIN_ALLOWED_ORIGINS = oldAllowed;
  }
});

test("rejects unauthenticated author previews before reading the puzzle catalog", async () => {
  const { currentPuzzle, adminIdentity } = await import("../dist/src/index.js");
  const request = (query, headers = {}) => ({ url: "https://emojizzle.com/api/puzzles/current", method: "GET", query: new URLSearchParams(query), headers: new Headers(headers), params: {} });
  for (const query of ["mode=next", "puzzle=12", "mode=daily&puzzle=20"]) {
    assert.equal((await currentPuzzle(request(query))).status, 401, query);
    assert.equal((await currentPuzzle(request(query, { cookie: "emoji_admin_session=legacy" }))).status, 401, query);
  }
  assert.equal((await adminIdentity(request("", { "x-ms-client-principal": "eyJ1c2VyUm9sZXMiOlsiYWRtaW4iXX0=" }))).status, 401);
});


test("maps signing-key outages separately from unknown keys", async () => {
  const signed = await token();
  const failed = wrapMicrosoftKeyResolver(async () => { throw new TypeError("network unavailable"); });
  assert.equal((await verifyAdminToken(signed, config, failed)).status, "unavailable");
  const noMatch = wrapMicrosoftKeyResolver(async () => { throw new errors.JWKSNoMatchingKey(); });
  assert.equal((await verifyAdminToken(signed, config, noMatch)).status, "unauthenticated");
});

test("authorizes originless application writes without trusting arbitrary browser origins", async () => {
  const keys = ["ADMIN_TENANT_ID", "ADMIN_API_CLIENT_ID", "ADMIN_BROWSER_CLIENT_IDS", "ADMIN_SMOKE_CLIENT_IDS", "ADMIN_AUTOMATION_CLIENT_IDS", "SITE_ORIGIN"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const oldFetch = globalThis.fetch;
  try {
    Object.assign(process.env, { ADMIN_TENANT_ID: tenantId, ADMIN_API_CLIENT_ID: apiClientId, ADMIN_BROWSER_CLIENT_IDS: browser, ADMIN_SMOKE_CLIENT_IDS: smoke, ADMIN_AUTOMATION_CLIENT_IDS: automation, SITE_ORIGIN: "https://emojizzle.com" });
    globalThis.fetch = async (input) => {
      assert.match(String(input), /^https:\/\/login\.microsoftonline\.com\//);
      return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const machineToken = await token({ azp: automation, idtyp: "app", scp: undefined, roles: ["Emojizzle.Automation"] });
    const userToken = await token();
    const request = (credential, origin) => ({ method: "POST", url: "https://emojizzle.com/api/manage/puzzles", headers: new Headers({ authorization: `Bearer ${credential}`, ...(origin ? { origin } : {}) }) });
    assert.equal((await authorizeAdmin(request(machineToken), "puzzles.write")).status, "ok");
    assert.equal((await authorizeAdmin(request(userToken), "puzzles.write")).status, "forbidden");
    assert.equal((await authorizeAdmin(request(userToken, "https://emojizzle.com"), "puzzles.write")).status, "ok");
    assert.equal((await authorizeAdmin(request(machineToken, "https://attacker.example"), "puzzles.write")).status, "forbidden");
  } finally {
    globalThis.fetch = oldFetch;
    for (const key of keys) if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
  }
});
