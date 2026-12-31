// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9476) The performance report on the command line: a file beside each module, and the whole text for `explain`. */
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { sourceFilePath } from "./cli/source-file.js";
import type { CompileResult } from "./index.js";
import { type CpuProfile, withMeasuredTime } from "./ir/text/measured-time.js";
import type { PerformanceReport } from "./ir/text/performance-report.js";

/** The report of `result`, the program of the file `entry`, with the times of the CPU profile in `profilePath`. Throws where that has none for it. */
export function cliPerformanceReport(
  { performanceReport: given }: CompileResult,
  entry: string,
  profilePath: string | undefined,
): PerformanceReport | undefined {
  const performanceReport = given && {
    ...given,
    functions: given.functions.map((fn) => ({ ...fn, file: relative("", sourceFilePath(fn.file, entry)) })),
  };
  if (profilePath === undefined) return performanceReport;
  if (!performanceReport) throw new Error("--cpu-profile needs the performance report, which only the IR path makes");
  const measured = withMeasuredTime(performanceReport, JSON.parse(readFileSync(profilePath, "utf8")) as CpuProfile);
  if (measured) return measured;
  throw new Error(
    `${profilePath} has no time of this program. Compile it with --no-optimize, which keeps the names of its ` +
      "functions, and run that module with: node --cpu-prof",
  );
}
