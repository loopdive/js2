// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8838) Prints a JavaScript or TypeScript file with the final IR of the standalone Prepared path behind each line.
//
// Usage: pnpm run annotate:ir <file>
//        pnpm run annotate:ir --slow <file>   (#9184) the places that decide at run time, the most costly first, and why
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { loweringTrace } from "../src/ir/lowering/lowering-trace.ts";
import { annotateProgramIr } from "../src/ir/text/annotate-program.ts";
import { formatSlowSpots, type SlowSpot, slowSpots } from "../src/ir/text/slow-spots.ts";
import { prepareProgram } from "./lib/prepare-program.mts";

/** The final IR of `source`; throws the compiler's reason for a program it refuses. */
function finalIr(fileName: string, source: string, backend?: "wasmgc" | "linear") {
  const result = loweringTrace.record(prepareProgram(fileName, source, { backend }).prepare);
  if (result.kind !== "prepared") throw new Error(`${fileName}: ${result.code}: ${result.detail}`);
  return result.program;
}

/** `source` with its IR. */
export function annotateIr(fileName: string, source: string, backend?: "wasmgc" | "linear"): string {
  return annotateProgramIr(finalIr(fileName, source, backend), source);
}

export function findSlowSpots(fileName: string, source: string): SlowSpot[] {
  return slowSpots(finalIr(fileName, source), source);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({ options: { slow: { type: "boolean" } }, allowPositionals: true });
  const [file] = positionals;
  if (!file) throw new Error("usage: pnpm run annotate:ir [--slow] <file>");
  const name = basename(file);
  const source = readFileSync(file, "utf8");
  process.stdout.write(values.slow ? formatSlowSpots(name, findSlowSpots(name, source)) : annotateIr(name, source));
}
