// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10787) Reports how much longer the compiler in the working tree takes than the one of the base commit. It never
// fails because of the result. Takes about four minutes.
//
//   npm run check:compile-time -- [--base <commit>] [--out <report.md>]
import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { REPO_ROOT } from "../octane/fetch.mjs";
import { bundleCompilers, child, requireBase } from "../speed-guard/compilers.mjs";
import { programs, WARM_UP } from "./programs.mts";
import { report } from "./report.mjs";

const OUT = join(REPO_ROOT, ".tmp", "compile-time");
/** One process per core of the runner. A multiple of four, so that every order of the two compilers counts the same. */
const PROCESSES = 4;
const TIMEOUT_MS = 12 * 60 * 1000;
/** The new space of the test262 worker (scripts/compiler-pool.ts). */
const NODE_OPTIONS = ["--expose-gc", "--min-semi-space-size=128", "--max-semi-space-size=128"];

const { values } = parseArgs({ options: { base: { type: "string" }, out: { type: "string" } } });
const base = execFileSync("git", ["rev-parse", requireBase(values.base)], { cwd: REPO_ROOT, encoding: "utf8" }).trim();

const compilers = await bundleCompilers(base, OUT);
const measured = programs();
const programsPath = join(OUT, "programs.json");
writeFileSync(programsPath, JSON.stringify(measured));

const runs = await Promise.all(
  Array.from({ length: PROCESSES }, async (_, turn) => {
    const args = [programsPath, compilers.base, compilers.head, String(turn)];
    const printed = await child(join(import.meta.dirname, "time.mjs"), args, {
      timeout: TIMEOUT_MS,
      nodeOptions: NODE_OPTIONS,
    });
    return JSON.parse(printed).slice(WARM_UP);
  }),
);
const files = measured.slice(WARM_UP).map(({ file }) => file);
const { text } = report(files, runs, base);
console.log(text);
if (values.out) writeFileSync(values.out, text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
