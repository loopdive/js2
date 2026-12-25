// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9476) Where the examples of a package module spend their time, function by function. */
import { Session } from "node:inspector/promises";
import { setFlagsFromString } from "node:v8";
import type { PreparedBenchmarkBinary } from "../../src/benchmarks/prepared-compile.ts";
import { withMeasuredTime } from "../../src/ir/text/measured-time.ts";
import { type PerformanceReport, roundedShare } from "../../src/ir/text/performance-report.ts";
import { callModule, ENTRY, type ModuleExports, type PackageModule } from "./program.mts";

const WARM_UP_MS = 2000;
const MEASURED_MS = 5000;
const SAMPLE_US = 200;
const NO_INLINING = ["--wasm-inlining-budget=0", "--wasm-inlining-max-size=0"];

function runFor(milliseconds: number, run: () => void): void {
  for (const end = performance.now() + milliseconds; performance.now() < end; ) run();
}

/** The report of `pkg` with the time that its examples take, without the functions that only carry the call. */
export async function measuredReport(
  pkg: PackageModule,
  { report, binary }: NonNullable<PreparedBenchmarkBinary["reported"]>,
  wrapper: string,
): Promise<PerformanceReport> {
  // V8 counts a function that it inlines for the function around it.
  for (const flag of NO_INLINING) setFlagsFromString(flag);
  const module = new WebAssembly.Module(binary as BufferSource);
  const exports = new WebAssembly.Instance(module).exports as unknown as ModuleExports;
  const requests = Object.entries(pkg.functions)
    .filter(([, { host }]) => !host)
    .map(([name, { example }]) => JSON.stringify([name, example]));
  const runAll = (): void => {
    for (const request of requests) callModule(exports, request);
  };
  runFor(WARM_UP_MS, runAll);
  const session = new Session();
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.setSamplingInterval", { interval: SAMPLE_US });
  await session.post("Profiler.start");
  runFor(MEASURED_MS, runAll);
  const { profile } = await session.post("Profiler.stop");
  session.disconnect();
  const measured = withMeasuredTime(report, profile);
  if (!measured) throw new Error(`${pkg.name}: the profile has no time of the package`);
  const own = measured.functions.filter(({ file }) => file !== wrapper && file !== ENTRY);
  const whole = own.reduce((sum, { time }) => sum + time!, 0);
  return { ...measured, functions: own.map((fn) => ({ ...fn, time: roundedShare(fn.time!, whole) })) };
}
