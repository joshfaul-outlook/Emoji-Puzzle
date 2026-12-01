import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const tenant = "11111111-1111-4111-8111-111111111111";
const admin = "22222222-2222-4222-8222-222222222222";
const fixture = resolve("tests/fixtures/fake-az-identity.mjs");
const provision = resolve("tools/identity/provision.mjs");
const manifest = JSON.parse(readFileSync("tools/identity/manifest.json", "utf8"));
function setup() {
  const dir = mkdtempSync(resolve(tmpdir(), "emojizzle-identity-provision-"));
  const az = resolve(dir, "az");
  copyFileSync(fixture, az); chmodSync(az, 0o755);
  const state = resolve(dir, "state.json");
  writeFileSync(state, JSON.stringify({ tenant, sequence: 0, applications: [], servicePrincipals: [], assignments: [], federation: [] }));
  const run = (apply = true) => spawnSync(process.execPath, [provision, `--tenant-id=${tenant}`, `--admin-object-id=${admin}`, ...(apply ? ["--apply"] : [])], { encoding: "utf8", env: { ...process.env, FAKE_AZ_STATE: state, PATH: `${dir}:${process.env.PATH}` } });
  return { dir, state, run, read: () => JSON.parse(readFileSync(state, "utf8")) };
}

test("Entra provisioning is reviewable and retryable without broadening roles", () => {
  const f = setup();
  try {
    const dry = f.run(false); assert.equal(dry.status, 0, dry.stderr); assert.equal(f.read().applications.length, 0);
    const first = f.run(); assert.equal(first.status, 0, first.stderr);
    const before = f.read();
    assert.equal(before.applications.length, 5);
    assert.equal(before.assignments.length, 4);
    assert.deepEqual(before.assignments.filter((item) => item.principalId === admin).map((item) => item.appRoleId).sort(), manifest.roles.filter((item) => item.allowedMemberTypes.includes("User")).map((item) => item.id).sort());
    const api = before.applications.find((item) => item.displayName === manifest.apiName);
    assert.equal(api.api.requestedAccessTokenVersion, 2);
    assert.equal(api.api.preAuthorizedApplications.length, 3);
    assert.ok(api.optionalClaims.accessToken.some((item) => item.name === "idtyp"));
    assert.equal(before.federation.length, 1);
    assert.equal(before.federation[0].subject, "repo:joshfaul-outlook/Emoji-Puzzle:environment:production");
    const second = f.run(); assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(f.read(), before);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test("Entra provisioning refuses unowned name collisions before any write", () => {
  const f = setup();
  try {
    const state = f.read(); state.applications.push({ id: "unowned", displayName: manifest.apiName, tags: [] });
    writeFileSync(f.state, JSON.stringify(state));
    const run = f.run(); assert.notEqual(run.status, 0); assert.match(run.stderr, /Conflicting or unowned application/);
    assert.deepEqual(f.read(), state);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});
