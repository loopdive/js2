// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#11072) `NODE_ENV=production node --import tsx run-in-node.mjs <package>...` runs the workloads of these packages in
// Node alone. Prints the results of the samples, twice, those of the generated driver, and the microseconds of one call.
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { packagePerfEntry } from "../../../scripts/lib/npm-compat-driver-program.mjs";
import { setupNpmCompatPackage } from "../npm-compat-setup.mjs";
import {
  buildNpmCompatPerfDriver,
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
  NPM_COMPAT_PERF_SPECS,
  withProbeEnvironment,
} from "../npm-compat-perf-specs.mjs";
import { packageNamespace } from "./workload.mjs";

const TIMED_MS = 50;

/**
 * What the driver answers for each sample, in a process without tsx, which imports an ES module as CommonJS from some
 * packages. A driver that makes guest files is left out: it would write them to this machine.
 */
function runDriver(spec, { driverRoot, specifier }) {
  if (spec.guestExecutables) return null;
  const file = join(driverRoot, `.js2-npm-workload-${process.pid}.mjs`);
  const print = `console.log(JSON.stringify([0, 1, 2].map((seed) => ${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(1, seed))));`;
  writeFileSync(file, `${buildNpmCompatPerfDriver(spec, specifier, "standalone-dynamic")}\n${print}`);
  try {
    return JSON.parse(execFileSync(process.execPath, [file], { encoding: "utf8" }));
  } finally {
    rmSync(file, { force: true });
  }
}

async function runNatively(spec, entry) {
  const namespace = await packageNamespace(entry, spec.parts);
  const runAll = () => spec.samples.map((text) => spec.nativeOperation(namespace, text));
  const results = runAll();
  const again = runAll();
  let calls = 0;
  const started = performance.now();
  while (performance.now() - started < TIMED_MS) calls += runAll().length;
  return { results, again, us: ((performance.now() - started) / calls) * 1000 };
}

const rows = {};
for (const name of process.argv.slice(2)) {
  const spec = NPM_COMPAT_PERF_SPECS[name];
  const entry = packagePerfEntry(setupNpmCompatPackage(name), spec);
  const native = await withProbeEnvironment(spec, () => runNatively(spec, entry));
  rows[name] = { ...native, driver: runDriver(spec, entry) };
}
process.stdout.write(JSON.stringify(rows), () => process.exit(0));
