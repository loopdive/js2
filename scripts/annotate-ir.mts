// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8838) Prints a JavaScript or TypeScript file with the final IR of the standalone Prepared path behind each line.
//
// Usage: pnpm run annotate:ir <file>
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { analyzeMultiSource } from "../src/checker/index.ts";
import { preparedSourceOptions } from "../src/compiler/prepared-code-strictness.ts";
import { preparedPresentationPolicy } from "../src/compiler/prepared-provider-census.ts";
import { loweringTrace } from "../src/ir/lowering/lowering-trace.ts";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.ts";
import { annotateProgramIr } from "../src/ir/text/annotate-program.ts";

/** `source` with its IR; throws the compiler's reason for a program it refuses. */
export function annotateIr(fileName: string, source: string): string {
  const entry = `./${fileName}`;
  const ast = analyzeMultiSource({ [entry]: source }, entry, undefined, { allowJs: true });
  const lane = { backend: "wasmgc", target: "standalone" } as const;
  const result = loweringTrace.record(() =>
    prepareWholeIrProgram({
      sourceFiles: ast.sourceFiles,
      entrySource: ast.entryFile,
      checker: ast.checker,
      policy: preparedPresentationPolicy(lane.backend, lane.target),
      deferTopLevelInit: false,
      ...preparedSourceOptions({}, lane),
    }),
  );
  if (result.kind !== "prepared") throw new Error(`${fileName}: ${result.code}: ${result.detail}`);
  return annotateProgramIr(result.program, source);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  if (!file) throw new Error("usage: pnpm run annotate:ir <file>");
  process.stdout.write(annotateIr(basename(file), readFileSync(file, "utf8")));
}
