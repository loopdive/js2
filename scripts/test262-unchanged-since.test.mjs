// #9060: a scheduled full test262 run is skipped when nothing that can change a result changed.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { stopUnchangedDailyRun, unchangedSince } from "./test262-unchanged-since.mjs";

const repository = "loopdive/js2";
const file = (filename, previous_filename) => ({ filename, previous_filename });
/** A fake `gh` that answers one comparison and the newest passed daily run, and records what it cancels. */
function fakeGh({ status = "ahead", files = [], last = { id: 1, head_sha: "old" } }) {
  const posted = [];
  const gh = (args) => {
    if (args.includes("POST")) return void posted.push(args.at(-1));
    if (args[1].includes("/compare/old...new")) return JSON.stringify({ status, files });
    if (args[1].includes("event=schedule&status=success")) return JSON.stringify({ workflow_runs: last ? [last] : [] });
    throw new Error(`HTTP 404 ${args[1]}`);
  };
  return { gh, posted };
}
const unchanged = (answer) => unchangedSince({ repository, base: "old", head: "new", gh: fakeGh(answer).gh });

test("docs, issue files and the website are no change; the compiler, the runner and the corpus are", () => {
  const harmless = [file("docs/a.md"), file("plan/issues/1-a.md"), file("website/index.html"), file("README.md")];
  assert.equal(unchanged({ files: harmless }), true);
  for (const path of ["src/index.ts", "tests/test262-runner.ts", "pnpm-lock.yaml", "test262"])
    assert.equal(unchanged({ files: [...harmless, file(path)] }), false, path);
  assert.equal(unchanged({ files: [file("docs/old.ts", "src/old.ts")] }), false);
});

test("any doubt counts as a change", () => {
  assert.equal(unchanged({ files: Array.from({ length: 300 }, (_, i) => file(`docs/${i}.md`)) }), false);
  assert.equal(unchanged({ status: "diverged" }), false);
  assert.equal(unchangedSince({ repository, base: "gone", head: "new", gh: fakeGh({}).gh }), false);
});

test("the daily run cancels itself only after a passed daily run with nothing new since", () => {
  const stop = (answer) => {
    const { gh, posted } = fakeGh(answer);
    stopUnchangedDailyRun({ repository, runId: "7", head: "new", gh, log: () => {} });
    return posted;
  };
  assert.deepEqual(stop({ files: [file("docs/a.md")] }), ["repos/loopdive/js2/actions/runs/7/force-cancel"]);
  assert.deepEqual(stop({ files: [file("src/a.ts")] }), []);
  assert.deepEqual(stop({ last: null }), []);
});

test("the daily run and the site refresh check out what the script reads", () => {
  const refresh = fs.readFileSync(new URL("../.github/workflows/test262-ir-site-refresh.yml", import.meta.url), "utf8");
  for (const path of ["test262-unchanged-since.mjs", "test262-paths-match.sh", "lib/gh-api-retry.mjs"])
    assert.match(refresh, new RegExp(` scripts/${path}\\n`));
});
