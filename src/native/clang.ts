// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The machine's own clang, which turns LLVM's text into code.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

/** The end of a program's name on this system. */
export const PROGRAM_SUFFIX = process.platform === "win32" ? ".exe" : "";

export interface ClangNeeds {
  /** The first release that will do. */
  readonly oldest: number;
  /** A processor for which it has to make code. Without one, this machine's. */
  readonly target?: string;
  /** What to say where no such clang is found. */
  readonly missing: string;
}

/** Releases that are installed under a name with their number, the newest first. */
const NUMBERED = Array.from({ length: 10 }, (_, i) => `clang-${24 - i}`);

/** 15 is the first that reads LLVM text with pointers that have no type of their own. */
const NATIVE: ClangNeeds = {
  oldest: 15,
  missing:
    "native programs need clang 15 or newer, and none was found. Install it (on Debian and Ubuntu: apt install clang, on macOS: xcode-select --install, on Windows: winget install LLVM.LLVM, and the C++ tools of Visual Studio), or name one in the variable CC",
};

export class NativeBuildError extends Error {
  override readonly name = "NativeBuildError";
}

function start(compiler: string, args: readonly string[]) {
  // A name may bring options along, but on Windows a folder has a space in its name.
  const [command, ...own] = existsSync(compiler) ? [compiler] : compiler.split(/\s+/);
  return spawnSync(command!, [...own, ...args], { encoding: "utf8" });
}

export function run(compiler: string, args: readonly string[]): void {
  const { error, status, stderr } = start(compiler, args);
  if (error) throw new NativeBuildError(`cannot run ${compiler}: ${error.message}`);
  if (status !== 0) throw new NativeBuildError(`${compiler} failed:\n${stderr.slice(0, 4000)}`);
}

/** The major version of a clang; undefined for anything else, such as gcc. Apple's 14.0.3 is LLVM 15. */
function clangVersion(compiler: string): number | undefined {
  const { stdout } = start(compiler, ["--version"]);
  const found = /(Apple )?clang version (\d+)\.(\d+)\.(\d+)/.exec(stdout ?? "");
  if (!found) return undefined;
  const [major, minor, patch] = found.slice(2).map(Number) as [number, number, number];
  if (!found[1] || major > 14) return major;
  return major === 14 && (minor > 0 || patch >= 3) ? 15 : major - 1;
}

/** The system that `compiler` makes programs for, as in `x86_64-pc-windows-msvc`. */
export const madeFor = (compiler: string): string => start(compiler, ["-dumpmachine"]).stdout?.trim() ?? "";

const makesCodeFor = (compiler: string, target: string): boolean =>
  new RegExp(`^\\s*${target}\\s`, "m").test(start(compiler, ["--print-targets"]).stdout ?? "");

/** The compiler `wanted` or, where that will not do, the first of this machine that does. */
export function findClang(wanted: string | undefined, { oldest, target, missing }: ClangNeeds = NATIVE): string {
  const fits = (compiler: string): boolean =>
    (clangVersion(compiler) ?? 0) >= oldest && (target === undefined || makesCodeFor(compiler, target));
  // CC often names gcc for other tools, which cannot read LLVM text.
  const chosen = [...(wanted ? [wanted] : []), "clang", "cc", ...NUMBERED].find(fits);
  if (chosen) return chosen;
  throw new NativeBuildError(missing);
}
