// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10217) The size of what `js2wasm` writes for a program by default. The playground runs a build that is quick to
 * make instead: not optimized, with the names of its functions, and set up so that it starts later.
 */
import binaryenUrl from "binaryen/index.js?url";
import type { CompileOptions } from "../../src/index.js";
import { OPTIMIZER_WARNING } from "../../src/shared/contracts/optimizer-warning.js";
import { compileProgram } from "./compile-program.js";
import { gzipSize } from "./gzip-size.js";
import "./ts-lib-files.js";

export interface SizeRequest {
  readonly sources: Readonly<Record<string, string>>;
  readonly entry: string;
  readonly options: Pick<CompileOptions, "target" | "webgpu">;
}

export interface OptimizedSize {
  readonly bytes: number;
  readonly gzipBytes: number | null;
}

/** `src/optimize.ts` loads Binaryen from here. A browser cannot find a package by its name. */
Object.assign(globalThis, { __js2wasmBinaryenModuleSpecifier: binaryenUrl });

/** `undefined` when the program does not compile, or Binaryen did not optimize it. */
export async function optimizedSize({ sources, entry, options }: SizeRequest): Promise<OptimizedSize | undefined> {
  const { success, binary, errors } = await compileProgram(sources, entry, { ...options, optimize: 3 });
  if (!success || errors.some(({ code }) => code === OPTIMIZER_WARNING)) return undefined;
  return { bytes: binary.length, gzipBytes: await gzipSize(binary) };
}
