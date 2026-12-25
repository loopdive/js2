// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8838) Prints a JavaScript or TypeScript file with the final IR of the standalone Prepared path behind each line.
//
// Usage: pnpm run annotate:ir <file>
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { loweringTrace } from "../src/ir/lowering/lowering-trace.ts";
import { annotateProgramIr } from "../src/ir/text/annotate-program.ts";
import { prepareProgram } from "./lib/prepare-program.mts";

/** The final IR of `source`; throws the compiler's reason for a program it refuses. */
export function finalIr(fileName: string, source: string, backend?: "wasmgc" | "linear") {
  const result = loweringTrace.record(prepareProgram(fileName, source, { backend }).prepare);
  if (result.kind !== "prepared") throw new Error(`${fileName}: ${result.code}: ${result.detail}`);
  return result.program;
}

/** `source` with its IR. */
export function annotateIr(fileName: string, source: string, backend?: "wasmgc" | "linear"): string {
  return annotateProgramIr(finalIr(fileName, source, backend), source);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file] = process.argv.slice(2);
  if (!file) throw new Error("usage: pnpm run annotate:ir <file>");
  process.stdout.write(annotateIr(basename(file), readFileSync(file, "utf8")));
}
