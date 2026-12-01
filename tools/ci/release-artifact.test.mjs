import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { seal, verify, resolveArtifact } from "./release-artifact.mjs";

const env = {
  GITHUB_SHA: "a".repeat(40),
  GITHUB_REPOSITORY: "owner/project",
  GITHUB_REF_NAME: "main",
  GITHUB_RUN_ID: "99",
  GH_TOKEN: "test-token",
};

test("sealed releases accept the original files and reject corruption, additions, removals and provenance changes", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "release-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "nested"));
  await writeFile(join(directory, "nested", "app.js"), "validated");
  await seal(directory, env);
  await verify(directory, env);
  await assert.rejects(
    verify(directory, { ...env, GITHUB_SHA: "b".repeat(40) }),
    /provenance/,
  );
  await assert.rejects(
    verify(directory, { ...env, GITHUB_REPOSITORY: "other/project" }),
    /provenance/,
  );
  await writeFile(join(directory, "nested", "app.js"), "corrupted");
  await assert.rejects(verify(directory, env), /checksum/);
  await writeFile(join(directory, "nested", "app.js"), "validated");
  await writeFile(join(directory, "extra.js"), "unexpected");
  await assert.rejects(verify(directory, env), /file list/);
  await rm(join(directory, "extra.js"));
  await writeFile(join(directory, "__proto__"), "unexpected");
  await assert.rejects(verify(directory, env), /file list/);
  await rm(join(directory, "__proto__"));
  await rm(join(directory, "nested", "app.js"));
  await assert.rejects(verify(directory, env), /file list/);
});

test("empty packages and symlinks cannot be sealed", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "release-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await assert.rejects(seal(directory, env), /empty/);
  await symlink("/etc/passwd", join(directory, "linked"));
  await assert.rejects(seal(directory, env), /symlinks/);
});

const run = {
  id: 12,
  head_sha: env.GITHUB_SHA,
  head_repository: { full_name: env.GITHUB_REPOSITORY },
  event: "push",
  head_branch: "main",
  status: "completed",
  conclusion: "failure",
  path: ".github/workflows/ci.yml",
};
const gate = { name: "release", status: "completed", conclusion: "success" };
const artifact = {
  id: 34,
  name: `validated-release-${env.GITHUB_SHA}`,
  expired: false,
  size_in_bytes: 100,
  workflow_run: { head_sha: env.GITHUB_SHA },
  digest: `sha256:${"c".repeat(64)}`,
};
const options = {
  workflow: "ci.yml",
  artifact: "validated-release",
  jobs: "release",
};

function mockApi({
  runs = [run],
  jobs = [gate],
  artifacts = [artifact],
  status = 200,
} = {}) {
  return async (url, init) => {
    assert.equal(init.headers.authorization, "Bearer test-token");
    const parsed = new URL(url);
    let data;
    if (parsed.pathname.endsWith("/artifacts")) data = { artifacts };
    else if (parsed.pathname.endsWith("/jobs")) data = { jobs };
    else if (/\/runs\/\d+$/.test(parsed.pathname)) data = runs[0];
    else data = { workflow_runs: runs };
    return { ok: status === 200, status, json: async () => data };
  };
}

test("a passed validation gate can be reused after the deployment failed", async () => {
  assert.deepEqual(await resolveArtifact(options, env, mockApi()), {
    run_id: "12",
    artifact_id: "34",
    artifact_digest: artifact.digest,
  });
});

test("an explicit validation-only dispatch is a trusted bootstrap", async () => {
  const result = await resolveArtifact(
    { ...options, runId: "12" },
    env,
    mockApi({ runs: [{ ...run, event: "workflow_dispatch" }] }),
  );
  assert.equal(result.run_id, "12");
});

test("automatic deployment can use its own already successful publishing gate only with explicit run ID", async () => {
  const api = mockApi({ runs: [{ ...run, id: 99, status: "in_progress" }] });
  await assert.rejects(resolveArtifact(options, env, api), /No retained/);
  assert.equal(
    (await resolveArtifact({ ...options, runId: "99" }, env, api)).run_id,
    "99",
  );
  await assert.rejects(
    resolveArtifact(
      { ...options, runId: "99" },
      env,
      mockApi({
        runs: [{ ...run, id: 99, status: "in_progress" }],
        jobs: [{ ...gate, conclusion: null, status: "in_progress" }],
      }),
    ),
    /No retained/,
  );
});

test("wrong SHA, fork, PR, workflow, branch, unfinished run or failed gate cannot supply a release", async (t) => {
  for (const [name, change] of Object.entries({
    sha: { head_sha: "b".repeat(40) },
    fork: { head_repository: { full_name: "attacker/project" } },
    pr: { event: "pull_request" },
    workflow: { path: ".github/workflows/other.yml" },
    branch: { head_branch: "feature" },
    unfinished: { status: "in_progress" },
  })) {
    await t.test(name, () =>
      assert.rejects(
        resolveArtifact(
          options,
          env,
          mockApi({ runs: [{ ...run, ...change }] }),
        ),
        /No retained/,
      ),
    );
  }
  await assert.rejects(
    resolveArtifact(
      options,
      env,
      mockApi({ jobs: [{ ...gate, conclusion: "failure" }] }),
    ),
    /No retained/,
  );
  await assert.rejects(
    resolveArtifact(options, env, mockApi({ jobs: [] })),
    /No retained/,
  );
});

test("expired, incorrectly named or wrong-revision artifacts are rejected", async () => {
  for (const change of [
    { expired: true },
    { name: "validated-release" },
    { workflow_run: { head_sha: "b".repeat(40) } },
    { size_in_bytes: 0 },
  ]) {
    await assert.rejects(
      resolveArtifact(
        options,
        env,
        mockApi({ artifacts: [{ ...artifact, ...change }] }),
      ),
      /No retained/,
    );
  }
});

test("metadata errors fail closed and invalid input cannot call the API", async () => {
  await assert.rejects(
    resolveArtifact(options, env, mockApi({ status: 403 })),
    /403/,
  );
  await assert.rejects(
    resolveArtifact({ ...options, runId: "12;echo" }, env, mockApi()),
    /numeric/,
  );
  await assert.rejects(
    resolveArtifact({ ...options, jobs: "" }, env, mockApi()),
    /requires/,
  );
  await assert.rejects(
    resolveArtifact({ ...options, jobs: "," }, env, mockApi()),
    /nonempty/,
  );
});
