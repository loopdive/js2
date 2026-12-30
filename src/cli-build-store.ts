// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10100) The build store of the command line: a directory with one file per finished build.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deserialize, serialize } from "node:v8";
import { commandStages, commandStore, importStore, type CommandWrites } from "./cli-command-store.js";
import { openCacheDirectory } from "./cli-cache-directory.js";
import { SHIPPED_LIBRARIES } from "./cli-library-store.js";
import { openLlvmObjects } from "./cli/llvm-objects.js";
import type { CompileResult, CompileOptions } from "./index.js";
import { completedRetry } from "./shared/contracts/optimizer-warning.js";
import type { OptimizeResult } from "./optimize.js";
import type { BuildStore } from "./ir-option/build-store.js";
import { llvmTool } from "./native/webassembly/optimize-module.js";
import { ts } from "./ts-api.js";
import { prepareWasmOptPath, resolveWasmOptPath } from "./wasm-opt-path.js";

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

/** Overlap the package probe with the compiler fingerprint. Finish both before keying any answer. */
export async function prepareBuildStore(cacheDir: string, usesLibraries: boolean) {
  const ready = prepareWasmOptPath();
  const files = openCacheDirectory(cacheDir, "builds");
  await ready;
  return openBuildStore(files, { usesLibraries });
}

/** `usesLibraries`: whether the builds of this process may be put on a compiled library. */
export function openBuildStore(
  cacheDir: string | ReturnType<typeof openCacheDirectory>,
  {
    usesLibraries,
    commandLine = fileURLToPath(import.meta.url),
    optimizer,
  }: { usesLibraries: boolean; commandLine?: string; optimizer?: CompileOptions["optimizer"] },
): BuildStore &
  Pick<ReturnType<typeof openCacheDirectory>, "sibling"> & {
    imports: (entry: string) => ReturnType<typeof importStore>;
    command: (graph: Uint8Array, batch?: CommandWrites) => ReturnType<typeof commandStore>;
    stages: (entry: string, graph: Uint8Array, batch: CommandWrites, text?: string) => ReturnType<typeof commandStages>;
  } {
  const { read, write, sibling } =
    typeof cacheDir === "string" ? openCacheDirectory(cacheDir, "builds", commandLine) : cacheDir;
  const around = surroundings(usesLibraries, commandLine);
  const llvm = optimizer && typeof cacheDir === "string" ? openLlvmObjects(cacheDir, llvmTool, commandLine) : undefined;
  const questionOf = (request: Parameters<BuildStore["read"]>[0]) =>
    serialize(request.options.optimizer ? [around, request, llvm?.identity] : [around, request]);
  const parts = sibling("optimized");
  function snapshots(name: string, batch?: CommandWrites) {
    const files = sibling(name);
    return batch ? batch.stage(files) : files;
  }
  return {
    sibling,
    llvm,
    imports: (entry) => importStore(sibling("imports"), serialize([ts.version, process.version, entry])),
    command: (graph, batch) => commandStore(snapshots("commands", batch), serialize([around, graph])),
    stages: (entry, graph, batch, text) =>
      commandStages((name) => snapshots(name, batch), serialize([around, entry, graph]), text),
    async optimize(binary, options, run) {
      const question = serialize([around, options, binary]);
      const checksum = (bytes: Uint8Array) => createHash("sha256").update(question).update(bytes).digest();
      const saved = parts.read(question);
      if (saved && saved.length > 32 && checksum(saved.subarray(32)).equals(saved.subarray(0, 32)))
        return deserialize(saved.subarray(32)) as OptimizeResult;
      const result = await run();
      const { warning } = result;
      if (result.optimized && (warning === undefined || completedRetry(warning))) {
        const bytes = serialize(result);
        parts.write(question, Buffer.concat([checksum(bytes), bytes]));
      }
      return result;
    },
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
