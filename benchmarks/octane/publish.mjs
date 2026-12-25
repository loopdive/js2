// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9435) The Octane series of the website: takes the node and ir rows of the last run (run.mjs) and writes
// `benchmarks/results/octane.json`, which benchmark-refresh.yml publishes from main. The runs published before stay in it
// as `history`.
//
//   node benchmarks/octane/publish.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { MANIFEST, REPO_ROOT } from "./fetch.mjs";

const RESULTS = join(REPO_ROOT, "benchmarks", "results");

/**
 * One program: times of one run in microseconds, for JavaScript in V8 and for the js2 module in V8. A program that
 * does not run has an `error` in place of the figures.
 */
function program(bench, { rows }) {
  const [node, js2] = ["node", "ir"].map((lane) => rows.find((row) => row.bench === bench && row.lane === lane));
  const name = MANIFEST.benchmarks[bench].suiteName;
  if (!js2?.minUsPerRun || !node?.minUsPerRun) {
    return { bench, name, error: js2?.error ?? js2?.reason ?? js2?.status ?? "not measured" };
  }
  return {
    bench,
    name,
    wasmUs: js2.minUsPerRun,
    jsUs: node.minUsPerRun,
    ...(js2.coldUs ? { coldWasmUs: js2.coldUs, coldJsUs: node.coldUs } : { coldError: js2.coldError }),
  };
}

/** The runs before this one, oldest first, each with the warm times of the programs that ran. */
function earlierRuns(previous, generatedAt) {
  const { history = [], js2Commit, programs } = previous;
  const last = {
    generatedAt: previous.generatedAt,
    js2Commit,
    programs: programs.filter(({ error }) => !error).map(({ name, wasmUs, jsUs }) => ({ name, wasmUs, jsUs })),
  };
  return [...history, last].filter((run) => run.programs.length > 0 && run.generatedAt < generatedAt);
}

/** The file of a run. `previous` is the file it replaces. */
export function publishedOctane(report, previous) {
  if (report.rows.length < Object.keys(MANIFEST.benchmarks).length * 2) {
    throw new Error("the run left programs out; publish only a run of all of them");
  }
  return {
    generatedAt: report.generatedAt,
    js2Commit: report.js2Commit,
    octaneCommit: report.octaneCommit,
    node: report.machine.node,
    compilerPath: "prepared-ir",
    programs: Object.keys(MANIFEST.benchmarks).map((bench) => program(bench, report)),
    excluded: report.excluded,
    history: earlierRuns(previous, report.generatedAt),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = (file) => JSON.parse(readFileSync(join(RESULTS, file), "utf8"));
  const published = publishedOctane(read("octane-latest.json"), read("octane.json"));
  writeFileSync(join(RESULTS, "octane.json"), `${JSON.stringify(published, null, 2)}\n`);
}
