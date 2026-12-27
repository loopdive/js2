// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10158) Popular npm packages as a user compiles them: a program of one file that imports nothing but the package goes
 * through the command `js2`, and what it prints is compared with Node. `run.mts` gives the compiler a resolved graph
 * instead, so it cannot see a package that the command does not read.
 *
 *   node scripts/npm-corpus/install.mjs
 *   npx tsx scripts/npm-corpus/command-line.mts [--packages a,b,c] [-- <flags for js2>]
 *
 * Exits with 1 if a package prints something else than in Node.
 */
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { INSTALL, installProblem, packageNames, writePrintingProgram } from "./program.mts";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
/** ES modules and CommonJS files, with and without type declarations of their own. */
const DEFAULT_PACKAGES = "acorn,camelcase,clsx,ms,semver";
const WASI_HOST = `
import { WASI } from "node:wasi";
import { readFileSync } from "node:fs";
const wasi = new WASI({ version: "preview1" });
const { instance } = await WebAssembly.instantiate(readFileSync(process.argv[1]), wasi.getImportObject());
process.exitCode = wasi.start(instance);`;

const { values, positionals: flags } = parseArgs({
  options: { packages: { type: "string", default: DEFAULT_PACKAGES } },
  allowPositionals: true,
});

const node = (...args: string[]): string =>
  execFileSync(process.execPath, ["--no-warnings", ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    stdio: "pipe",
    timeout: 900_000,
  });

/** What the program prints when it is compiled by the command, or why it prints nothing. */
function printedOnJs2(name: string, program: string): string {
  const out = join(INSTALL, "command-line", name);
  try {
    node("--import", "tsx", "src/cli.ts", program, "--target", "wasi", "-O0", "--no-dts", "-o", out, ...flags);
    return node("--input-type=module", "-e", WASI_HOST, join(out, "main.wasm"));
  } catch (error) {
    return (error as { stderr?: string }).stderr || String(error);
  }
}

const problem = installProblem();
if (problem) throw new Error(problem);
const names = values.packages === "all" ? packageNames() : values.packages.split(",");
let wrong = 0;
for (const name of names) {
  const program = writePrintingProgram(name);
  const [expected, printed] = [node(program), printedOnJs2(name, program)];
  const isRight = printed === expected;
  if (!isRight) wrong++;
  console.log(
    isRight ? `ok ${name}` : `WRONG ${name}\n  Node: ${expected.trim()}\n  js2:  ${printed.trim().slice(0, 600)}`,
  );
}
console.log(`${names.length - wrong} of ${names.length} packages print the same as in Node`);
process.exitCode = wrong > 0 ? 1 : 0;
