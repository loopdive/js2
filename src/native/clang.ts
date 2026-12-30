// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The machine's own clang, which turns LLVM's text into code.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename } from "node:path";

/** The end of a program's name on this system. */
export const PROGRAM_SUFFIX = process.platform === "win32" ? ".exe" : "";

export interface ClangTool {
  readonly compiler: string;
  readonly version: string;
  readonly flags: readonly string[];
}

/** One compiler and its object flags. The variant selects the optimization level or native source file. */
export interface LlvmObjects {
  readonly tool: ClangTool;
  readonly identity: string;
  read(text: string, variant: string): Uint8Array | undefined;
  write(text: string, variant: string, object: Uint8Array): void;
}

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

/** A plain driver can take independent compile and link commands. A CC wrapper may add its own inputs. */
export const isClangDriver = (compiler: string) =>
  (!/\s/.test(compiler) || existsSync(compiler)) && /^(?:clang|cc)(?:-\d+)?(?:\.exe)?$/i.test(basename(compiler));

function start(compiler: string, args: readonly string[]) {
  // A name may bring options along, but on Windows a folder has a space in its name.
  const [command, ...own] = existsSync(compiler) ? [compiler] : compiler.split(/\s+/);
  return spawnSync(command!, [...own, ...args], { encoding: "utf8" });
}

export const clangFailure = (compiler: string, stderr: string) =>
  new NativeBuildError(`${compiler} failed:\n${stderr.slice(0, 4000)}`);

export function run(compiler: string, args: readonly string[]): void {
  const { error, status, stderr } = start(compiler, args);
  if (error) throw new NativeBuildError(`cannot run ${compiler}: ${error.message}`);
  if (status !== 0) throw clangFailure(compiler, stderr);
}

/** Ask the selected driver for its own profile reader, including versioned LLVM installations. */
export function profileReader({ compiler, version }: Pick<ClangTool, "compiler" | "version">): string {
  const name = "llvm-profdata" + PROGRAM_SUFFIX;
  const path = start(compiler, ["-print-prog-name=" + name]).stdout?.trim();
  if (path && existsSync(path)) return path;
  const numbered = `llvm-profdata-${clangVersion(version)}${PROGRAM_SUFFIX}`;
  if (!version.includes("Apple clang") && start(numbered, ["--version"]).status === 0) return numbered;
  return version.includes("Apple clang") ? "xcrun llvm-profdata" : name;
}

/** The major version of a clang; undefined for anything else, such as gcc. Apple's 14.0.3 is LLVM 15. */
function clangVersion(stdout: string): number | undefined {
  const found = /(Apple )?clang version (\d+)\.(\d+)\.(\d+)/.exec(stdout ?? "");
  if (!found) return undefined;
  const [major, minor, patch] = found.slice(2).map(Number) as [number, number, number];
  if (!found[1] || major > 14) return major;
  return major === 14 && (minor > 0 || patch >= 3) ? 15 : major - 1;
}

/** The system that `compiler` makes programs for, as in `x86_64-pc-windows-msvc`. */
export const madeFor = (compiler: string): string => start(compiler, ["-dumpmachine"]).stdout?.trim() ?? "";

/** With -v clang reports its version on stderr alongside the targets on stdout. */
function versionFor(compiler: string, target?: string): string | undefined {
  if (target) {
    const list = start(compiler, ["-v", "--print-targets"]);
    if (list.error) return undefined;
    const supports = new RegExp(`^\\s*${target}\\s`, "m");
    if (list.status === 0 && clangVersion(list.stderr) !== undefined)
      return supports.test(list.stdout) ? list.stderr : undefined;
    // A wrapper may only understand separate queries.
    if (!supports.test(start(compiler, ["--print-targets"]).stdout ?? "")) return undefined;
  }
  const { status, stdout } = start(compiler, ["--version"]);
  return status === 0 ? stdout : undefined;
}

/** The compiler `wanted` or, where that will not do, the first of this machine that does. */
export function selectClang(wanted: string | undefined, { oldest, target, missing }: ClangNeeds = NATIVE) {
  // CC often names gcc for other tools, which cannot read LLVM text.
  for (const compiler of new Set([...(wanted ? [wanted] : []), "clang", "cc", ...NUMBERED])) {
    const version = versionFor(compiler, target);
    if (version && (clangVersion(version) ?? 0) >= oldest) return { compiler, version };
  }
  throw new NativeBuildError(missing);
}

export const findClang = (wanted: string | undefined, needs = NATIVE): string => selectClang(wanted, needs).compiler;
