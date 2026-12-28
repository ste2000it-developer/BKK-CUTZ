// Read-only production Pages release preflight. No deploy or Firebase API calls.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO = "ste2000it-developer/BKK-CUTZ";
export const ACK = "BACKEND VERIFIED - PUBLISH BKK-CUTZ";
export const REQUIRED_JOBS = ["app-tests", "security-rules", "recovery-drill", "acceptance-flow", "release-preflight", "browser-flow", "dependency-audit"];
const isSHA = value => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
const integer = value => Number.isSafeInteger(value) && value > 0;
function requireCondition(ok, message) { if (!ok) throw new Error(message); }

export function verifyContext(env, expectedProject, checkoutSHA) {
  requireCondition(env.GITHUB_REPOSITORY?.toLowerCase() === REPO.toLowerCase(), "Wrong repository");
  requireCondition(env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.GITHUB_REF === "refs/heads/main", "Release requires manual dispatch on main");
  const sha = env.GITHUB_SHA;
  requireCondition(isSHA(sha) && env.APPROVED_SHA === sha && checkoutSHA === sha, "Approved, workflow, and checked-out SHAs must match");
  requireCondition(typeof expectedProject === "string" && /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(expectedProject)
    && !expectedProject.startsWith("demo-") && env.APPROVED_PROJECT === expectedProject
    && env.CONFIGURED_PROJECT === expectedProject, "Approved Firebase project must match repository and build configuration");
  requireCondition(typeof env.APPROVED_BUCKET === "string" && /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(env.APPROVED_BUCKET)
    && env.CONFIGURED_BUCKET === env.APPROVED_BUCKET, "Approved Storage bucket must match build configuration");
  requireCondition(env.CUTOVER_ACK === ACK, "Backend and cutover acknowledgement required");
  requireCondition(typeof env.RELEASE_RECORD === "string" && env.RELEASE_RECORD.trim().length >= 4
    && env.RELEASE_RECORD.length <= 300, "A reviewed cutover record reference is required");
  return sha;
}
export function verifyPublisher(head, pages, sha) {
  requireCondition(head?.ref === "refs/heads/main" && head?.object?.sha === sha, "main advanced or cannot be verified; stop release");
  requireCondition(pages?.build_type === "workflow", "GitHub Pages source must be GitHub Actions, not branch publishing");
}
export function selectLatestRun(response, sha) {
  const runs = response?.workflow_runs;
  requireCondition(Array.isArray(runs) && runs.length > 0 && response.total_count === runs.length, "Complete exact-commit CI run list required");
  requireCondition(runs.every(r => r.head_sha === sha && r.head_branch === "main" && r.event === "push"
    && integer(r.id) && integer(r.run_number) && integer(r.run_attempt)), "Unexpected or malformed CI run metadata");
  const sorted = [...runs].sort((a, b) => b.run_number - a.run_number || b.id - a.id);
  const latest = sorted[0];
  requireCondition(latest.status === "completed" && latest.conclusion === "success", "Latest exact-commit CI run is not successful; no release");
  return latest;
}
export function verifyJobs(response, run) {
  const jobs = response?.jobs;
  requireCondition(Array.isArray(jobs) && response.total_count === jobs.length, "Complete CI job list required");
  requireCondition(jobs.every(j => j.run_id === run.id && j.status === "completed" && j.conclusion === "success"), "CI job failed, skipped, or not completed");
  for (const name of REQUIRED_JOBS) {
    requireCondition(jobs.filter(j => j.name === name).length === 1, "Required CI job missing or duplicated: " + name);
  }
}
export function verifyRelease(env, expectedProject, checkoutSHA, getJSON) {
  const sha = verifyContext(env, expectedProject, checkoutSHA);
  const repo = "/repos/" + REPO;
  verifyPublisher(getJSON(repo + "/git/ref/heads/main"), getJSON(repo + "/pages"), sha);
  const run = selectLatestRun(getJSON(repo + "/actions/workflows/stability-check.yml/runs?branch=main&event=push&head_sha=" + sha + "&per_page=100"), sha);
  verifyJobs(getJSON(repo + "/actions/runs/" + run.id + "/attempts/" + run.run_attempt + "/jobs?per_page=100"), run);
  // Repeat head check after reading CI to narrow races with new pushes.
  requireCondition(getJSON(repo + "/git/ref/heads/main")?.object?.sha === sha, "main changed during verification");
  return {sha, runId: run.id, runAttempt: run.run_attempt};
}
function ghJSON(endpoint) {
  // Fixed GET requests; GitHub's runner provides gh and GH_TOKEN. No user text is executed.
  return JSON.parse(execFileSync("gh", ["api", "--method", "GET", endpoint], {encoding: "utf8", maxBuffer: 8*1024*1024, stdio: ["ignore", "pipe", "inherit"]}));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = JSON.parse(readFileSync(fileURLToPath(new URL("../.firebaserc", import.meta.url)), "utf8"));
    const checkedOut = execFileSync("git", ["rev-parse", "HEAD"], {encoding: "utf8"}).trim();
    const result = verifyRelease(process.env, config.projects?.default, checkedOut, ghJSON);
    console.log("Release preflight passed for exact source " + result.sha + " (CI run " + result.runId + ", attempt " + result.runAttempt + ").");
    console.log("Backend verification and owner-authorized cutover record remain manual evidence.");
  } catch (error) {
    console.error("Release blocked: " + error.message);
    process.exitCode = 1;
  }
}
