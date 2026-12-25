// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Runs the machine's own C compiler on a translated module.

import { spawnSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { moduleToC } from "./module-to-c.js";

/** Tried in this order when nobody names a compiler: clang's code was the faster one in our measurements. */
const COMPILERS = ["clang", "cc", "gcc"];

const FLAGS = [
  "-std=gnu11",
  "-O2",
  // JavaScript's numbers: a product and a sum are rounded one by one.
  "-ffp-contract=off",
  "-fno-strict-aliasing",
  "-w",
];
/** Rounding, counting bits and shuffling bytes as instructions, on every x86-64 processor since about 2009. */
const X64_FLAGS = ["-march=x86-64-v2"];

/** Leaves the names of functions out; Apple's linker has no such option. */
const STRIP = process.platform === "darwin" ? [] : ["-s"];

export class NativeBuildError extends Error {
  override readonly name = "NativeBuildError";
}

/** Writes the WASI command `binary`, which keeps its objects in linear memory, as a program for this machine. */
export function buildExecutable(binary: Uint8Array, output: string, compiler = process.env.CC): { compiler: string } {
  if (process.platform === "win32")
    throw new NativeBuildError("native programs can be built on Linux and macOS, not on Windows yet");
  const chosen = compiler || COMPILERS.find((name) => spawnSync(name, ["--version"], { stdio: "ignore" }).status === 0);
  if (!chosen)
    throw new NativeBuildError(
      "no C compiler found. Install clang or gcc (on macOS: xcode-select --install), or name one in the variable CC",
    );
  const text = moduleToC(binary);
  // Beside the result, so that it appears there finished or not at all.
  const folder = mkdtempSync(join(tmpdir(), "js2-native-"));
  const unfinished = join(dirname(output), `.${process.pid}.js2-native`);
  try {
    const source = join(folder, "program.c");
    writeFileSync(source, text);
    const flags = process.arch === "x64" ? [...FLAGS, ...X64_FLAGS] : FLAGS;
    const [command, ...own] = chosen.split(/\s+/);
    const run = spawnSync(command!, [...own, ...flags, source, "-o", unfinished, "-lm", ...STRIP], {
      encoding: "utf8",
    });
    if (run.error) throw new NativeBuildError(`cannot run ${chosen}: ${run.error.message}`);
    if (run.status !== 0) throw new NativeBuildError(`${chosen} failed:\n${run.stderr.slice(0, 4000)}`);
    renameSync(unfinished, output);
  } finally {
    rmSync(folder, { recursive: true, force: true });
    rmSync(unfinished, { force: true });
  }
  return { compiler: chosen };
}
