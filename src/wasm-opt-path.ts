// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Which `wasm-opt` executable `optimize.ts` runs (#1580, #6478, #9368). */

import { BINARYEN_COMPACT_IMPORTS_DISABLE_FLAG } from "./binaryen-features.js";
import { getSyncNodeLoader } from "./env.js";

type Load = (name: string) => unknown;

const compactImports = new Map<string, boolean>();

/** Binaryen 132 added compact imports. Ask the executable itself, including downstream builds with backports.
 * A successful query also tells us that the packaged executable runs on this machine. */
function probe(exec: typeof import("node:child_process").execFileSync, executable: string): boolean {
  try {
    const help = exec(executable, ["--help"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
    });
    compactImports.set(executable, help.includes(BINARYEN_COMPACT_IMPORTS_DISABLE_FLAG));
    return true;
  } catch {
    return false;
  }
}

/** A user executable on PATH needs no package probe. Older builds without help get the base feature flags. */
export function wasmOptSupportsCompactImports(
  exec: typeof import("node:child_process").execFileSync,
  executable: string,
): boolean {
  if (!compactImports.has(executable) && !probe(exec, executable)) compactImports.set(executable, false);
  return compactImports.get(executable)!;
}

/**
 * `bin/<file>` of the package `name` that resolves from one of the `anchors` and runs. By default it is looked for from
 * this file: a globally installed js2 has its dependencies beside itself, not beside the program it compiles.
 */
function* packagedExecutable(
  load: Load,
  name: string,
  file: string,
  anchors = [import.meta.url],
): Generator<string, string | undefined, boolean> {
  const { createRequire } = load("node:module") as typeof import("node:module");
  const { join } = load("node:path") as typeof import("node:path");
  const { execFileSync } = load("node:child_process") as typeof import("node:child_process");
  const executables = anchors.flatMap((anchor) => {
    try {
      return [join(createRequire(anchor).resolve(`${name}/package.json`), "..", "bin", file)];
    } catch {
      return [];
    }
  });
  for (const executable of new Set(executables)) {
    if (yield executable) return executable;
    try {
      execFileSync(executable, ["--version"], { stdio: ["ignore", "ignore", "ignore"], timeout: 5_000 });
      compactImports.set(executable, false);
      return executable;
    } catch {
      // Try the next package.
    }
  }
  return undefined;
}

/** The programs called `file` on PATH, in its order. `packaged`: an npm package put it there, not the user. */
function onPath(load: Load, file: string): { path: string; packaged: boolean }[] {
  const { accessSync, constants, realpathSync, statSync } = load("node:fs") as typeof import("node:fs");
  const { delimiter, join } = load("node:path") as typeof import("node:path");
  return (process.env.PATH ?? "")
    .split(delimiter)
    .filter((directory) => directory !== "")
    .flatMap((directory) => {
      const path = join(directory, file);
      try {
        accessSync(path, constants.X_OK);
        return statSync(path).isFile() ? [{ path, packaged: /[\\/]node_modules[\\/]/.test(realpathSync(path)) }] : [];
      } catch {
        return [];
      }
    });
}

interface WasmOpt {
  readonly path: string;
  /** Only the platform package is known to be native. A PATH entry can be a script. */
  readonly nativePackage: boolean;
}

function* findWasmOpt(load: Load): Generator<string, WasmOpt | null, boolean> {
  const file = process.platform === "win32" ? "wasm-opt.exe" : "wasm-opt";
  const found = onPath(load, file);
  const own = found.find(({ packaged }) => !packaged)?.path;
  if (own) return { path: own, nativePackage: false };
  const native = yield* packagedExecutable(load, `@wasm-opt/${process.platform}-${process.arch}`, file);
  if (native) return { path: native, nativePackage: true };
  const path =
    found[0]?.path ??
    (yield* packagedExecutable(load, "binaryen", "wasm-opt", [`file://${process.cwd()}/`, import.meta.url]));
  return path ? { path, nativePackage: false } : null;
}

// Probing a package spawns a process; binaryen's JavaScript build alone takes
// 290 ms to print its version. PATH is the only input that changes within a
// process (tests put a fake wasm-opt there), so it is the key (#6478).
let resolved: { envPath: string | undefined; tool: WasmOpt | null } | undefined;

/**
 * The wasm-opt executable to run, looked up once per process and PATH:
 *
 *   1. one the user put on PATH;
 *   2. Binaryen's native build from js2's optional dependency
 *      `@wasm-opt/<platform>-<arch>`: several cores, the same bytes as the
 *      JavaScript build of that version;
 *   3. one an npm package put on PATH, usually binaryen's JavaScript build
 *      under `node_modules/.bin`;
 *   4. the `binaryen` package beside the program, for a run without npx (#1580),
 *      else the one beside js2, for a run from another folder with a Node that is
 *      too old for the native build (#9826).
 */
export function resolveWasmOpt(): WasmOpt | null {
  const load = getSyncNodeLoader();
  if (!load) return null;
  const envPath = process.env.PATH;
  if (resolved === undefined || resolved.envPath !== envPath) {
    const search = findWasmOpt(load);
    const { execFileSync } = load("node:child_process") as typeof import("node:child_process");
    let step = search.next();
    while (!step.done) step = search.next(probe(execFileSync, step.value));
    resolved = { envPath, tool: step.value ?? null };
  }
  return resolved.tool;
}

export function resolveWasmOptPath(): string | null {
  return resolveWasmOpt()?.path ?? null;
}

/** The CLI can run the package's help command while hashing the compiler files.
 * Both callers follow the same search, including the fallback to --version. */
export async function prepareWasmOptPath() {
  const load = getSyncNodeLoader();
  if (!load) return;
  const envPath = process.env.PATH;
  if (resolved && resolved.envPath === envPath) return;
  const { execFile, execFileSync } = load("node:child_process") as typeof import("node:child_process");
  const search = findWasmOpt(load);
  let step = search.next();
  while (!step.done) {
    const executable = step.value;
    const runs = await new Promise<boolean>((done) => {
      try {
        const child = execFile(executable, ["--help"], { encoding: "utf8", timeout: 5_000 }, (error, help) => {
          // The synchronous probe discards stderr. A verbose tool can fill the asynchronous reader's buffer.
          if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return done(probe(execFileSync, executable));
          if (!error) compactImports.set(executable, help.includes(BINARYEN_COMPACT_IMPORTS_DISABLE_FLAG));
          done(!error);
        });
        child.stdin?.end();
      } catch {
        done(false);
      }
    });
    if (process.env.PATH !== envPath) return;
    step = search.next(runs);
  }
  resolved = { envPath, tool: step.value ?? null };
}
