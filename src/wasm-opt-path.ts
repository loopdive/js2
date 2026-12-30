// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Which `wasm-opt` executable `optimize.ts` runs (#1580, #6478, #9368). */

import { getSyncNodeLoader } from "./env.js";

type Load = (name: string) => unknown;

/**
 * `bin/<file>` of the package `name` that resolves from one of the `anchors` and runs. By default it is looked for from
 * this file: a globally installed js2 has its dependencies beside itself, not beside the program it compiles.
 */
function packagedExecutable(load: Load, name: string, file: string, anchors = [import.meta.url]): string | undefined {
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
  return [...new Set(executables)].find((executable) => {
    try {
      execFileSync(executable, ["--version"], { stdio: ["ignore", "ignore", "ignore"], timeout: 5_000 });
      return true;
    } catch {
      return false;
    }
  });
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

function findWasmOpt(load: Load): WasmOpt | null {
  const file = process.platform === "win32" ? "wasm-opt.exe" : "wasm-opt";
  const found = onPath(load, file);
  const own = found.find(({ packaged }) => !packaged)?.path;
  if (own) return { path: own, nativePackage: false };
  const native = packagedExecutable(load, `@wasm-opt/${process.platform}-${process.arch}`, file);
  if (native) return { path: native, nativePackage: true };
  const path =
    found[0]?.path ?? packagedExecutable(load, "binaryen", "wasm-opt", [`file://${process.cwd()}/`, import.meta.url]);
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
  if (!resolved || resolved.envPath !== envPath) resolved = { envPath, tool: findWasmOpt(load) };
  return resolved.tool;
}

export function resolveWasmOptPath(): string | null {
  return resolveWasmOpt()?.path ?? null;
}
