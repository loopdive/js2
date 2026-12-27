// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Runs the machine's own clang on a translated module and the runtime beside it.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { sharedBytesModule } from "../compiler/shared-bytes-module.js";
import { SHARED_BYTES } from "../shared/contracts/shared-bytes.js";
import { moduleToLlvm, type NativeEntries } from "./module-to-llvm.js";
import { MAIN_C, RUNTIME_C } from "./runtime-c.js";
import { SHARED_BYTES_C, SHARED_BYTES_PREFIX } from "./shared-bytes-c.js";
import { HAS_THREADS_C, nativeThreads } from "./threads-c.js";
import { WASI_RUNTIME_C } from "./wasi-c.js";
import { WEBGPU_RUNTIME_C } from "./webgpu-c.js";

/** The first release that reads LLVM text with pointers that have no type of their own. */
const OLDEST_CLANG = 15;
const NAMES = ["clang", "cc", ...Array.from({ length: 10 }, (_, i) => `clang-${OLDEST_CLANG + 9 - i}`)];

/** A processor with one instruction for a product and a sum would round once where JavaScript rounds twice. */
const FLAGS = ["-w", "-ffp-contract=off"];
/** Names the processor whose instructions a program may use. */
const PROCESSOR_FLAG = process.arch === "x64" ? "-march" : "-mcpu";

/**
 * The mathematics library only where the program calls it, 0.3 MB of memory otherwise, and no names of functions.
 * Apple's linker has neither option, and the library is part of the system there.
 */
export const LINK = process.platform === "darwin" ? ["-lm"] : ["-Wl,--as-needed", "-lm", "-s"];

export class NativeBuildError extends Error {
  override readonly name = "NativeBuildError";
}

export interface NativeOptions {
  /** clang's name of the processor. Without it the program is made for the one it is built on. */
  readonly cpu?: string;
  readonly compiler?: string;
  /** The folder of a release of wgpu-native, with `include` and `lib`, for a program that uses WebGPU. */
  readonly webgpu?: string;
  readonly library?: NativeLibrary;
}

/** Functions that a program imports and this machine's code answers. */
export interface NativeLibrary {
  /** The module that they are imported from: `js2_<module>_<name>` is the function in C, which gets the memory first. */
  readonly module: string;
  /** Files and options for clang. */
  readonly link: readonly string[];
}

/** The part in C that starts the module, and the exports it calls. */
export interface ProgramMain {
  readonly text: string;
  readonly entries: NativeEntries;
}

const COMMAND: ProgramMain = { text: MAIN_C, entries: { names: ["_start"] } };

const WEBGPU_LIBRARY = `libwgpu_native.${process.platform === "darwin" ? "dylib" : "so"}`;

/** What clang needs to join the graphics library. The program looks for it beside itself, then where it was built. */
function webgpuFlags(folder: string): string[] {
  const [include, lib] = [resolve(folder, "include"), resolve(folder, "lib")];
  if (!existsSync(join(lib, WEBGPU_LIBRARY)) || !existsSync(include))
    throw new NativeBuildError(
      `${folder} does not hold include and lib/${WEBGPU_LIBRARY}: name the unpacked release of wgpu-native for this machine`,
    );
  const beside = process.platform === "darwin" ? "@executable_path" : "$ORIGIN";
  return [`-I${include}`, `-L${lib}`, "-lwgpu_native", ...[beside, lib].map((path) => `-Wl,-rpath,${path}`)];
}

/** The module behind the shared buffers of a program, with functions that the program and C can call. */
const sharedBytesToLlvm = (): string =>
  moduleToLlvm(sharedBytesModule(), { names: Object.keys(SHARED_BYTES), prefix: SHARED_BYTES_PREFIX });

/** The files that make up the program, by their names. */
export function nativeSources(
  binary: Uint8Array,
  main: ProgramMain = COMMAND,
  { webgpu, library }: Pick<NativeOptions, "webgpu" | "library"> = {},
): Record<string, string> {
  const text = moduleToLlvm(binary, main.entries, library?.module);
  const shares = text.includes(`@${SHARED_BYTES_PREFIX}`);
  const threads = text.includes("@js2_ask_threads(") ? nativeThreads(binary) : undefined;
  const modules = { "program.ll": text, ...threads?.modules };
  if (webgpu === undefined && Object.values(modules).some((module) => module.includes("@js2_webgpu(")))
    throw new NativeBuildError("the program uses WebGPU: name a release of wgpu-native with --native-webgpu");
  return {
    ...modules,
    ...(shares ? { "shared-bytes.ll": sharedBytesToLlvm() } : {}),
    "runtime.c": [
      ...(threads ? [HAS_THREADS_C] : []),
      RUNTIME_C,
      WASI_RUNTIME_C,
      ...(shares ? [SHARED_BYTES_C] : []),
      ...(threads ? [threads.host] : []),
      ...(webgpu ? [WEBGPU_RUNTIME_C] : []),
      main.text,
    ].join("\n"),
  };
}

/**
 * Writes `binary`, which keeps its objects in linear memory, as a program for this machine. It is a WASI command unless
 * `main` starts it in another way.
 */
export function buildExecutable(
  binary: Uint8Array,
  output: string,
  { cpu = "native", compiler: wanted = process.env.CC?.trim(), webgpu, library }: NativeOptions = {},
  main: ProgramMain = COMMAND,
): { compiler: string } {
  if (process.platform === "win32")
    throw new NativeBuildError("native programs can be built on Linux and macOS, not on Windows yet");
  if (existsSync(output) && statSync(output).isDirectory())
    throw new NativeBuildError(
      `the program cannot be written: ${output} is a directory. Choose another one with --out`,
    );
  const compiler = findClang(wanted);
  const parts = nativeSources(binary, main, { webgpu, library });
  // Beside the result, so that it appears there finished or not at all.
  const folder = mkdtempSync(join(tmpdir(), "js2-native-"));
  const unfinished = join(dirname(output), `.${process.pid}.js2-native`);
  try {
    for (const [name, part] of Object.entries(parts)) writeFileSync(join(folder, name), part);
    const flags = ["-O3", ...(webgpu ? webgpuFlags(webgpu) : [])];
    const inputs = [...Object.keys(parts).map((name) => join(folder, name)), ...(library?.link ?? [])];
    runClang(compiler, [...flags, ...inputs, "-o", unfinished, ...LINK], cpu);
    renameSync(unfinished, output);
  } finally {
    rmSync(folder, { recursive: true, force: true });
    rmSync(unfinished, { force: true });
  }
  return { compiler };
}

/** Runs `compiler` with the flags that give the numbers of JavaScript. */
export function runClang(compiler: string, args: readonly string[], cpu = "native"): void {
  const [command, ...own] = compiler.split(/\s+/);
  const run = spawnSync(command!, [...own, ...FLAGS, `${PROCESSOR_FLAG}=${cpu}`, ...args], { encoding: "utf8" });
  if (run.error) throw new NativeBuildError(`cannot run ${compiler}: ${run.error.message}`);
  if (run.status !== 0) throw new NativeBuildError(`${compiler} failed:\n${run.stderr.slice(0, 4000)}`);
}

/** The major version of a clang; undefined for anything else, such as gcc. Apple's 14.0.3 is LLVM 15. */
function clangVersion(compiler: string): number | undefined {
  const [command, ...own] = compiler.split(/\s+/);
  const { stdout } = spawnSync(command!, [...own, "--version"], { encoding: "utf8" });
  const found = /(Apple )?clang version (\d+)\.(\d+)\.(\d+)/.exec(stdout ?? "");
  if (!found) return undefined;
  const [major, minor, patch] = found.slice(2).map(Number) as [number, number, number];
  if (!found[1] || major > 14) return major;
  return major === 14 && (minor > 0 || patch >= 3) ? 15 : major - 1;
}

export function findClang(wanted: string | undefined): string {
  const fits = (compiler: string): boolean => (clangVersion(compiler) ?? 0) >= OLDEST_CLANG;
  // CC often names gcc for other tools, which cannot read LLVM text.
  const chosen = [...(wanted ? [wanted] : []), ...NAMES].find(fits);
  if (chosen) return chosen;
  throw new NativeBuildError(
    `native programs need clang ${OLDEST_CLANG} or newer, and none was found. Install it (on Debian and Ubuntu: apt install clang, on macOS: xcode-select --install), or name one in the variable CC`,
  );
}
