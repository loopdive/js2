// Did anything that can change a test262 result change on main between two commits? (#9060)
//
// A scheduled full run is skipped when the answer is a proven "no". Any doubt counts as a change, so it runs:
// a diff the API cut off, a commit that is not an ancestor, a failed request.
//
// Usage: node scripts/test262-unchanged-since.mjs
//   On the daily run of test262-sharded.yml: cancels this run when main has not changed since the last daily run
//   that passed (GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SHA and GH_TOKEN set).
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ghWithRetry } from "./lib/gh-api-retry.mjs";

const MATCHER = fileURLToPath(new URL("test262-paths-match.sh", import.meta.url));
/** The compare API lists at most this many files. */
const FILE_LIMIT = 300;

/** True when no file that can change a test262 result differs between `base` and its descendant `head`. */
export function unchangedSince({ repository, base, head, gh = ghWithRetry }) {
  if (base === head) return true;
  try {
    const { status, files } = JSON.parse(gh(["api", `repos/${repository}/compare/${base}...${head}`]));
    if (status !== "ahead" || files.length >= FILE_LIMIT) return false;
    const paths = files.flatMap((file) => [file.filename, file.previous_filename ?? []].flat());
    // The corpus itself: the matcher answers for the merge queue, which does not list it.
    if (paths.includes("test262")) return false;
    return execFileSync("bash", [MATCHER], { input: paths.join("\n"), encoding: "utf8" }).trim() === "false";
  } catch (error) {
    console.error(`cannot compare ${base} with ${head}, so it counts as changed: ${error.message}`);
    return false;
  }
}

/** Cancels the daily run `runId` when it would measure what the last passed daily run measured. */
export function stopUnchangedDailyRun({ repository, runId, head, gh = ghWithRetry, log = console.log }) {
  const last = JSON.parse(
    gh([
      "api",
      `repos/${repository}/actions/workflows/test262-sharded.yml/runs?branch=main&event=schedule&status=success&per_page=1`,
    ]),
  ).workflow_runs[0];
  if (!last || !unchangedSince({ repository, base: last.head_sha, head, gh })) {
    log("something that can change test262 results changed since the last daily run: measuring");
    return false;
  }
  log(`nothing that can change test262 results changed since run ${last.id} (${last.head_sha}): cancelling this run`);
  // A plain cancel would still start the jobs that run under always().
  gh(["api", "-X", "POST", `repos/${repository}/actions/runs/${runId}/force-cancel`]);
  return true;
}

const invokedDirectly = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly)
  stopUnchangedDailyRun({
    repository: process.env.GITHUB_REPOSITORY,
    runId: process.env.GITHUB_RUN_ID,
    head: process.env.GITHUB_SHA,
  });
