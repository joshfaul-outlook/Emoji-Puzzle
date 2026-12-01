// Shared, dependency-free release contract. Keep copies identical across projects.
import { createHash } from "node:crypto";
import {
  appendFile,
  lstat,
  readdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

const manifestName = ".release-manifest.json";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function identity(env) {
  if (!/^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? ""))
    throw new Error("GITHUB_SHA must be an exact commit SHA.");
  if (!/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY ?? ""))
    throw new Error("GITHUB_REPOSITORY is required.");
  return { sha: env.GITHUB_SHA, repository: env.GITHUB_REPOSITORY };
}

async function files(directory, relative = "") {
  const result = Object.create(null);
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("Release root must be a real directory.");
  for (const name of (await readdir(directory)).sort()) {
    const key = relative ? `${relative}/${name}` : name;
    if (key === manifestName) continue;
    const path = join(directory, name);
    const entry = await lstat(path);
    if (entry.isSymbolicLink())
      throw new Error(`Archive symlinks in a tar before sealing: ${key}`);
    if (entry.isDirectory()) Object.assign(result, await files(path, key));
    else if (entry.isFile()) result[key] = hash(await readFile(path));
    else throw new Error(`Unsupported release entry: ${key}`);
  }
  return result;
}

export async function seal(directory, env = process.env) {
  const artifactFiles = await files(directory);
  if (!Object.keys(artifactFiles).length)
    throw new Error("Cannot seal an empty release.");
  const manifest = { version: 1, ...identity(env), files: artifactFiles };
  await writeFile(
    join(directory, manifestName),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return manifest;
}

export async function verify(directory, env = process.env) {
  const expected = identity(env);
  const manifestPath = join(directory, manifestName);
  if (
    !(await lstat(manifestPath)).isFile() ||
    (await lstat(manifestPath)).isSymbolicLink()
  )
    throw new Error("Invalid release manifest.");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (
    manifest.version !== 1 ||
    manifest.sha !== expected.sha ||
    manifest.repository !== expected.repository
  )
    throw new Error(
      "Release provenance does not match the requested commit and repository.",
    );
  const actual = await files(directory);
  const names = Object.keys(actual).sort();
  if (
    !names.length ||
    !manifest.files ||
    JSON.stringify(names) !== JSON.stringify(Object.keys(manifest.files).sort())
  )
    throw new Error("Release file list changed.");
  for (const name of names) {
    if (manifest.files[name] !== actual[name])
      throw new Error(`Release checksum mismatch: ${name}`);
  }
  return manifest;
}

export async function resolveArtifact(
  options,
  env = process.env,
  request = fetch,
) {
  const { sha, repository } = identity(env);
  const { workflow, artifact, jobs, runId } = options;
  const branches = options.branches ?? env.GITHUB_REF_NAME;
  if (!workflow || !artifact || !jobs || !branches)
    throw new Error(
      "resolve requires --workflow, --artifact, --jobs and a trusted branch (--branches or GITHUB_REF_NAME).",
    );
  if (runId && !/^\d+$/.test(runId))
    throw new Error("--run-id must be numeric.");
  if (!env.GH_TOKEN) throw new Error("GH_TOKEN with actions:read is required.");
  const requiredJobs = jobs.split(",").filter(Boolean);
  const allowedBranches = branches.split(",").filter(Boolean);
  if (!requiredJobs.length || !allowedBranches.length) {
    throw new Error(
      "resolve requires nonempty validation jobs and trusted branches.",
    );
  }
  const base = `${env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${repository}`;
  async function api(path) {
    const response = await request(`${base}${path}`, {
      headers: {
        authorization: `Bearer ${env.GH_TOKEN}`,
        accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok)
      throw new Error(
        `GitHub Actions metadata request failed (${response.status}).`,
      );
    return response.json();
  }
  async function pages(path, key) {
    const result = [];
    for (let page = 1; page <= 10; page += 1) {
      const data = await api(
        `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`,
      );
      const entries = data[key];
      if (!Array.isArray(entries))
        throw new Error(`Invalid GitHub ${key} response.`);
      result.push(...entries);
      if (entries.length < 100) return result;
    }
    throw new Error("Too many Actions metadata pages; supply --run-id.");
  }
  const runs = runId
    ? [await api(`/actions/runs/${runId}`)]
    : await pages(
        `/actions/workflows/${encodeURIComponent(workflow)}/runs?head_sha=${sha}`,
        "workflow_runs",
      );
  for (const run of runs) {
    // Automatic releases may consume their own bundle once its publishing gate passed.
    const explicitCurrentRun =
      runId === env.GITHUB_RUN_ID && String(run.id) === env.GITHUB_RUN_ID;
    const trusted =
      run.head_sha === sha &&
      run.head_repository?.full_name === repository &&
      ["push", "workflow_dispatch"].includes(run.event) &&
      allowedBranches.includes(run.head_branch) &&
      (run.status === "completed" || explicitCurrentRun) &&
      run.path === `.github/workflows/${workflow}` &&
      (String(run.id) !== env.GITHUB_RUN_ID || explicitCurrentRun);
    if (!trusted) continue;
    const validationJobs = await pages(
      `/actions/runs/${run.id}/jobs?filter=latest`,
      "jobs",
    );
    if (
      !requiredJobs.every((name) =>
        validationJobs.some(
          (job) =>
            job.name === name &&
            job.status === "completed" &&
            job.conclusion === "success",
        ),
      )
    )
      continue;
    const artifacts = await pages(
      `/actions/runs/${run.id}/artifacts`,
      "artifacts",
    );
    const found = artifacts.find(
      (entry) =>
        entry.name === `${artifact}-${sha}` &&
        !entry.expired &&
        entry.size_in_bytes > 0 &&
        entry.workflow_run?.head_sha === sha,
    );
    if (!found) continue;
    return {
      run_id: String(run.id),
      artifact_id: String(found.id),
      artifact_digest: found.digest ?? "",
    };
  }
  throw new Error(
    `No retained, validated ${artifact} bundle for ${sha}. Run validation for this commit (validate_only=true where provided), then retry deployment. Never rebuild during deployment.`,
  );
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "seal" || command === "verify") {
    if (args.length !== 1)
      throw new Error(`${command} requires one release directory.`);
    const manifest = await (command === "seal" ? seal : verify)(
      resolve(args[0]),
    );
    console.log(
      `${command}: ${Object.keys(manifest.files).length} files for ${manifest.sha}`,
    );
    return;
  }
  if (command !== "resolve")
    throw new Error(
      "Usage: release-artifact.mjs seal|verify DIRECTORY, or resolve --workflow FILE --artifact NAME --jobs JOB[,JOB] [--run-id ID] [--branches main,deploy]",
    );
  const options = {};
  const keys = {
    "--workflow": "workflow",
    "--artifact": "artifact",
    "--jobs": "jobs",
    "--run-id": "runId",
    "--branches": "branches",
  };
  for (let i = 0; i < args.length; i += 2) {
    const key = keys[args[i]];
    const value = args[i + 1];
    if (!key || !value) throw new Error("Invalid resolver arguments.");
    options[key] = value;
  }
  const result = await resolveArtifact(options);
  const output =
    Object.entries(result)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n") + "\n";
  if (process.env.GITHUB_OUTPUT)
    await appendFile(process.env.GITHUB_OUTPUT, output);
  else process.stdout.write(output);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
