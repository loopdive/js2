// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869, #8944) The small programs that the tests of the type analysis run.
import { readFileSync } from "node:fs";

/** The programs of one file, each after a line with its name. */
export function programsIn(file: string): [name: string, source: string][] {
  const text = readFileSync(new URL(`../fixtures/type-view/programs/${file}.js`, import.meta.url), "utf8");
  return [...text.matchAll(/^\/\/\/\/ (.*)\n((?:(?!\/\/\/\/ ).*\n)*)/gm)].map(([, name, source]) => [name!, source!]);
}
