// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10100) The build store of the command line: a directory with one file per finished build.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deserialize, serialize } from "node:v8";
import { openCacheDirectory } from "./cli-cache-directory.js";
import { SHIPPED_LIBRARIES } from "./cli-library-store.js";
import { openLlvmObjects } from "./cli/llvm-objects.js";
import type { CompileResult, CompileOptions } from "./index.js";
import type { BuildStore } from "./ir-option/build-store.js";
import { llvmTool } from "./native/webassembly/optimize-module.js";
import { ts } from "./ts-api.js";
import { resolveWasmOptPath } from "./wasm-opt-path.js";

/** The switches of the compiler (`readEnv`), but the one for its self-checks, which change no build. */
const SWITCH = /^(JS2WASM|IR)_(?!VALIDATE_PREPARED$)/;

function wasmOptContent(): string | undefined {
  const path = resolveWasmOptPath();
  return path === null ? undefined : createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * What decides about a build and is neither its program nor the compiler's own files: TypeScript, `wasm-opt`, the
 * switches in the environment, Node, whose `Math` computes constants, and the compiled libraries it may be put on.
 */
function surroundings(usesLibraries: boolean, commandLine: string) {
  const libraries = join(dirname(commandLine), SHIPPED_LIBRARIES);
  return {
    typescript: ts.version,
    wasmOpt: wasmOptContent(),
    switches: Object.entries(process.env)
      .filter(([name]) => SWITCH.test(name))
      .sort(([one], [other]) => (one < other ? -1 : 1)),
    versions: [process.version, process.platform, process.arch],
    libraries: usesLibraries && (existsSync(libraries) ? readdirSync(libraries).sort() : []),
  };
}

/** `usesLibraries`: whether the builds of this process may be put on a compiled library. */
export function openBuildStore(
  cacheDir: string,
  {
    usesLibraries,
    commandLine = fileURLToPath(import.meta.url),
    optimizer,
  }: { usesLibraries: boolean; commandLine?: string; optimizer?: CompileOptions["optimizer"] },
): BuildStore {
  const { read, write } = openCacheDirectory(cacheDir, "builds", commandLine);
  const around = surroundings(usesLibraries, commandLine);
  const llvm = optimizer && openLlvmObjects(cacheDir, llvmTool, commandLine);
  const questionOf = (request: Parameters<BuildStore["read"]>[0]) =>
    serialize(request.options.optimizer ? [around, request, llvm?.identity] : [around, request]);
  return {
    llvm,
    read(request) {
      if (request.options.optimizer && !llvm) return undefined;
      const kept = read(questionOf(request));
      try {
        return kept && (deserialize(kept) as CompileResult);
      } catch {
        // A damaged file is no answer: the program is compiled again and written over it.
        return undefined;
      }
    },
    write(request, build) {
      if (!request.options.optimizer || llvm) write(questionOf(request), serialize(build));
    },
  };
}
