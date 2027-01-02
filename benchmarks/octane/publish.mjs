// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9435) The Octane series of the website: takes the node row and the js2 rows of the last run (run.mjs) and writes
// `benchmarks/results/octane.json`, which benchmark-refresh.yml publishes from main. The runs published before stay in it
// as `history`.
//
//   node benchmarks/octane/publish.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { MANIFEST, REPO_ROOT } from "./fetch.mjs";

const RESULTS = join(REPO_ROOT, "benchmarks", "results");

/** What js2 compiled for in each lane, under the names of the test262 runs. */
const TARGETS = { ir: "standalone", "ir-linear": "linear", native: "native" };

/**
 * One program for one target: times of one run in microseconds, for JavaScript in V8 and for the js2 build. A program
 * that does not run has an `error` in place of the figures. `withoutLlvm` marks a build that LLVM usually optimizes (#11103). The steps (#11078) are those of the whole first call, which
 * does `firstRuns` runs.
 */
function program(bench, lane, { rows }) {
  const target = TARGETS[lane];
  const [node, js2] = ["node", lane].map((measured) =>
    rows.find((row) => row.bench === bench && row.lane === measured),
  );
  // The first call of a program does `minReps` runs.
  const { suiteName: name, minReps } = MANIFEST.benchmarks[bench];
  if (!js2?.minUsPerRun || !node?.minUsPerRun) {
    return { bench, name, target, error: js2?.error ?? js2?.reason ?? js2?.status ?? "not measured" };
  }
  return {
    bench,
    name,
    target,
    wasmUs: js2.minUsPerRun,
    jsUs: node.minUsPerRun,
    ...(lane !== "ir" && js2.optimizer === undefined ? { withoutLlvm: true } : {}),
    wasmBytes: js2.binaryBytes,
    jsBytes: node.scriptBytes,
    ...(js2.coldUs
      ? {
          coldWasmUs: js2.coldUs / minReps,
          coldJsUs: node.coldUs / minReps,
          firstRuns: minReps,
          coldWasmSteps: js2.coldSteps,
          coldJsSteps: node.coldSteps,
        }
      : { coldError: js2.coldError }),
  };
}

/** The runs before this one, oldest first, each with the warm times of the programs that ran. */
function earlierRuns(previous, generatedAt) {
  const { history = [], js2Commit, programs } = previous;
  const last = {
    generatedAt: previous.generatedAt,
    js2Commit,
    programs: programs
      .filter(({ error }) => !error)
      .map(({ name, target, wasmUs, jsUs }) => ({ name, target, wasmUs, jsUs })),
  };
  return [...history, last].filter((run) => run.programs.length > 0 && run.generatedAt < generatedAt);
}

/** The file of a run. `previous` is the file it replaces. */
export function publishedOctane(report, previous) {
  const benches = Object.keys(MANIFEST.benchmarks);
  const lanes = Object.keys(TARGETS);
  if (report.rows.length < benches.length * (lanes.length + 1)) {
    throw new Error("the run left programs out; publish only a run of all of them");
  }
  const { node, v8, cpu, cpus } = report.machine;
  return {
    generatedAt: report.generatedAt,
    js2Commit: report.js2Commit,
    octaneCommit: report.octaneCommit,
    environment: { node, v8, cpu, cpus },
    compilerPath: "prepared-ir",
    programs: benches.flatMap((bench) => lanes.map((lane) => program(bench, lane, report))),
    excluded: report.excluded,
    history: earlierRuns(previous, report.generatedAt),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = (file) => JSON.parse(readFileSync(join(RESULTS, file), "utf8"));
  const published = publishedOctane(read("octane-latest.json"), read("octane.json"));
  writeFileSync(join(RESULTS, "octane.json"), `${JSON.stringify(published, null, 2)}\n`);
}
