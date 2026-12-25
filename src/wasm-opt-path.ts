// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Which `wasm-opt` executable `optimize.ts` runs (#1580, #6478, #9368). */

type ExecFileSync = typeof import("node:child_process").execFileSync;

/**
 * A synchronous `require` that resolves from `anchor` (default: the working
 * directory), or undefined outside Node. `process.getBuiltinModule` (Node ≥ 22) is the one way to reach
 * `node:module` that works in CJS hosts, ESM hosts and esbuild bundles; Vite
 * does not follow it, so browser bundles stay free of Node modules (#1580).
 */
export function nodeRequire(anchor = `file://${process.cwd()}/`): NodeRequire | undefined {
  const getBuiltin = (process as unknown as { getBuiltinModule?: (name: string) => unknown }).getBuiltinModule;
  const nodeModule = getBuiltin?.("node:module") as typeof import("node:module") | undefined;
  return nodeModule?.createRequire?.(anchor);
}

/** `bin/<file>` of the package `name`, if the package resolves from `anchor` and the file runs. */
function packagedExecutable(
  execFileSync: ExecFileSync,
  name: string,
  file: string,
  anchor?: string,
): string | undefined {
  try {
    const req = nodeRequire(anchor);
    if (!req) return undefined;
    const { join } = req("node:path") as typeof import("node:path");
    const executable = join(req.resolve(`${name}/package.json`), "..", "bin", file);
    execFileSync(executable, ["--version"], { stdio: ["ignore", "ignore", "ignore"], timeout: 5_000 });
    return executable;
  } catch {
    return undefined;
  }
}

/**
 * (#9368) Binaryen's native build from js2's own optional dependency
 * `@wasm-opt/<platform>-<arch>`: several cores, the same bytes as the
 * JavaScript build of that version. Resolved from this file, because a
 * globally installed js2 has its dependencies beside itself, not beside the
 * program it compiles.
 */
function nativePackage(execFileSync: ExecFileSync): string | undefined {
  const file = process.platform === "win32" ? "wasm-opt.exe" : "wasm-opt";
  return packagedExecutable(execFileSync, `@wasm-opt/${process.platform}-${process.arch}`, file, import.meta.url);
}

/** `wasm-opt` on PATH. `packaged`: an npm package put it there, not the user. */
function onPath(execFileSync: ExecFileSync): { path: string; packaged: boolean } | undefined {
  try {
    const path = execFileSync("which", ["wasm-opt"], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (!path) return undefined;
    const { realpathSync } = nodeRequire()!("node:fs") as typeof import("node:fs");
    return { path, packaged: /[\\/]node_modules[\\/]/.test(realpathSync(path)) };
  } catch {
    return undefined;
  }
}

// The lookup spawns up to three processes; binaryen's JavaScript build alone
// takes 290 ms to print its version. PATH is the only input that changes within
// a process (tests put a fake wasm-opt there), so it is the key (#6478).
// `path: null` = looked up under that PATH, nothing usable found.
let resolved: { envPath: string | undefined; path: string | null } | undefined;

/**
 * The wasm-opt executable to run, looked up once per process and PATH:
 *
 *   1. one the user put on PATH;
 *   2. the native build js2 brings along;
 *   3. one an npm package put on PATH, usually binaryen's JavaScript build
 *      under `node_modules/.bin`;
 *   4. the `binaryen` package beside the program, for a run without npx (#1580).
 */
export function resolveWasmOptPath(execFileSync: ExecFileSync): string | null {
  const envPath = process.env.PATH;
  if (resolved === undefined || resolved.envPath !== envPath) {
    const found = onPath(execFileSync);
    const path =
      (found && !found.packaged ? found.path : undefined) ??
      nativePackage(execFileSync) ??
      found?.path ??
      packagedExecutable(execFileSync, "binaryen", "wasm-opt");
    resolved = { envPath, path: path ?? null };
  }
  return resolved.path;
}
