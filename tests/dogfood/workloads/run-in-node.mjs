// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#11072) `NODE_ENV=production node --import tsx run-in-node.mjs <package>...` runs the workloads of these packages in
// Node alone. Prints the results of the samples, twice, and the microseconds of one call.
import { packagePerfEntry } from "../../../scripts/lib/npm-compat-driver-program.mjs";
import { setupNpmCompatPackage } from "../npm-compat-setup.mjs";
import { NPM_COMPAT_PERF_SPECS } from "../npm-compat-perf-specs.mjs";
import { packageNamespace } from "./workload.mjs";

const TIMED_MS = 50;

const rows = {};
for (const name of process.argv.slice(2)) {
  const spec = NPM_COMPAT_PERF_SPECS[name];
  const namespace = await packageNamespace(packagePerfEntry(setupNpmCompatPackage(name), spec), spec.parts);
  const runAll = () => spec.samples.map((text) => spec.nativeOperation(namespace, text));
  const results = runAll();
  const again = runAll();
  let calls = 0;
  const started = performance.now();
  while (performance.now() - started < TIMED_MS) calls += runAll().length;
  rows[name] = { results, again, us: ((performance.now() - started) / calls) * 1000 };
}
process.stdout.write(JSON.stringify(rows), () => process.exit(0));
