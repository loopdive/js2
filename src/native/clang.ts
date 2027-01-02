// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The machine's own clang, which turns LLVM's text into code.

import { preparedValidationEnabled } from "../shared/contracts/prepared-validation.js";
import { execFile, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { availableParallelism } from "node:os";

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
  /** The text is in pieces. Where it was cut makes no difference. */
  read(text: readonly string[], variant: string): Uint8Array | undefined;
  write(text: readonly string[], variant: string, object: Uint8Array): void;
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

/** Whether objects of clang can be kept: only if it is known which program makes them. */
export const keepsObjects = (wanted = process.env.CC?.trim()): boolean =>
  !preparedValidationEnabled() && (!wanted || isClangDriver(wanted));

function start(compiler: string, args: readonly string[], diagnostics?: string) {
  // A name may bring options along, but on Windows a folder has a space in its name.
  const [command, ...own] = existsSync(compiler) ? [compiler] : compiler.split(/\s+/);
  const argv = [...own, ...args];
  if (!diagnostics) return spawnSync(command!, argv, { encoding: "utf8" });
  // LLVM can warn once per changed function, beyond spawnSync's pipe buffer.
  const file = openSync(diagnostics, "w");
  try {
    const result = spawnSync(command!, argv, { encoding: "utf8", stdio: ["ignore", "pipe", file] });
    return { ...result, stderr: readFileSync(diagnostics, "utf8") };
  } finally {
    closeSync(file);
  }
}

export const clangFailure = (compiler: string, stderr: string) => {
  const message = stderr.length > 4000 ? `${stderr.slice(0, 2000)}\n…\n${stderr.slice(-2000)}` : stderr;
  return new NativeBuildError(`${compiler} failed:\n${message}`);
};

export function run(compiler: string, args: readonly string[], diagnostics?: string): string | undefined {
  const { error, status, stderr } = start(compiler, args, diagnostics);
  if (error) throw new NativeBuildError(`cannot run ${compiler}: ${error.message}`);
  if (status !== 0) throw clangFailure(compiler, stderr);
  if (diagnostics) return stderr;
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

/**
 * (#10853) Flags to compile and link with, so that the linker also puts small functions of one unit into another. None
 * where LLVM's own linker of the same release is missing: another one cannot read what this clang writes.
 */
export function acrossUnits({ compiler, version }: Pick<ClangTool, "compiler" | "version">, jobs: number): string[] {
  if (!madeFor(compiler).includes("linux")) return [];
  const linker = start(compiler, ["-print-prog-name=ld.lld"]).stdout.trim();
  const release = /LLD (\d+)\./.exec(start(linker, ["--version"]).stdout ?? "")?.[1];
  if (Number(release) !== clangVersion(version)) return [];
  return ["-flto=thin", `-flto-jobs=${jobs}`, `--ld-path=${linker}`];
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
// A processor with one instruction for a product and a sum would round once where JavaScript rounds twice.
const processorFlag = process.arch === "x64" ? "-march" : "-mcpu";
/** A fused product and sum would round once where JavaScript rounds twice. */
export const machineFlags = (cpu: string, quiet = true) => [
  ...(quiet ? ["-w"] : []),
  "-ffp-contract=off",
  `${processorFlag}=${cpu}`,
];
export const nativeLevel = "-O3";
export const objectFlags = (cpu: string, level = nativeLevel) => [...machineFlags(cpu), level];

const canInspect = (compiler: string) => process.platform !== "win32" && !compiler.includes(" ");
const inspection = (cpu: string) => [...objectFlags(cpu), "-###", "-c", "-x", "ir", "-", "-o", "program.o"];

export interface DriverAnswer {
  readonly compiler: string;
  readonly cpu: string;
  readonly output: string;
}

/** Start the read-only driver query during this build's frontend work. No answer survives the build. */
export function inspectDriver(cpu = "native", compiler = process.env.CC?.trim() || "clang") {
  if (!canInspect(compiler) || availableParallelism() < 2) return;
  return new Promise<DriverAnswer>((resolve) => {
    const driver = execFile(compiler, inspection(cpu), (error, _stdout, stderr) => {
      resolve({ compiler, cpu, output: error ? "" : stderr });
    });
    driver.stdin?.end();
  });
}

function driverOutput(compiler: string, cpu: string, answer?: DriverAnswer) {
  if (answer?.compiler === compiler && answer.cpu === cpu) return answer.output;
  const { status, stderr } = start(compiler, inspection(cpu));
  return status === 0 ? stderr : "";
}

/** One driver query gives the toolchain version, the system and the effective CPU flags for the object cache. */
function inspectedToolchain(compiler: string, cpu: string, answer?: DriverAnswer) {
  if (!canInspect(compiler)) return undefined;
  const invocation = driverOutput(compiler, cpu, answer);
  const system = /^Target: (\S+)/m.exec(invocation)?.[1];
  const isNative = invocation.includes('"-cc1"') && (clangVersion(invocation) ?? 0) >= NATIVE.oldest;
  return system && isNative ? { compiler, system, invocation } : undefined;
}

/** Only with an `invocation` can objects be kept. */
export function nativeToolchain(
  wanted: string | undefined,
  cpu: string,
  caching: boolean,
  answer?: DriverAnswer,
): { compiler: string; system: string; invocation?: string } {
  const preferred = wanted || "clang";
  const first = caching ? inspectedToolchain(preferred, cpu, answer) : undefined;
  if (first) return first;
  const compiler = findClang(wanted);
  const found = caching && compiler !== preferred ? inspectedToolchain(compiler, cpu) : undefined;
  return found ?? { compiler, system: madeFor(compiler) };
}
