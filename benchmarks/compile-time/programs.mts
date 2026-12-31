// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10787) The programs whose compile time is reported: test262 files with their harness, as the queue compiles them.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { options } from "../../scripts/ir-census/prepared-toolchain.mts";
import { assembleOriginalHarness } from "../../tests/test262-original-harness.ts";
import { parseMeta } from "../../tests/test262-runner.ts";
import { REPO_ROOT } from "../octane/fetch.mjs";

/** The first lines of files.txt only warm the compilers up. */
export const WARM_UP = 4;

function program(file: string) {
  const text = readFileSync(join(REPO_ROOT, "test262/test", file), "utf8");
  const meta = parseMeta(text);
  return { file, source: assembleOriginalHarness(text, meta).primary.source, options: options(meta) };
}

export const programs = () =>
  readFileSync(join(import.meta.dirname, "files.txt"), "utf8")
    .trim()
    .split("\n")
    .map(program);
