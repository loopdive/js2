// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) Prints a JavaScript or TypeScript file with the types of the standalone Prepared path as annotations and, to
// stderr, how many of them are proven.
//
// Usage: pnpm run annotate:types <file>
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { renderTypes } from "./lib/type-view/render.mts";
import { viewTypes } from "./lib/type-view/spots.mts";
import { typeStatistic } from "./lib/type-view/statistic.mts";

export function annotateTypes(fileName: string, source: string): { source: string; statistic: string } {
  const view = viewTypes(fileName, source);
  return { source: renderTypes(source, view), statistic: typeStatistic(view) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  if (!file) throw new Error("usage: pnpm run annotate:types <file>");
  try {
    const { source, statistic } = annotateTypes(basename(file), readFileSync(file, "utf8"));
    process.stdout.write(source);
    process.stderr.write(statistic);
  } catch (error) {
    // The compiler refuses the program, or it has TypeScript that cannot be erased.
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
