// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compile a C program (`frontend/c/`) with the optimizer and the backends of JavaScript programs. The module is a WASI
 * command, whose memory belongs to the program alone.
 */
import { emitBinary } from "../emit/binary.js";
import type { CSource } from "../frontend/c/preprocessor.js";
import { cProgram, type CProgramOptions } from "../frontend/c/program.js";
import type { LoopSharing } from "../ir/passes/share-loops.js";
import {
  launchStubs,
  shareLoopsWithHost,
} from "../runtime/platform/shared-loops.js";
import { toAddressedCommand } from "../runtime/platform/wasi/addressed-command.js";
import { WASI } from "../runtime/platform/wasi/system-calls.js";
import { compileSourceProgram } from "./source-program.js";

export interface CCompileOptions extends CProgramOptions {
  /** (#8599) Loops with much work and independent passes ask the host to divide them (`shared-loops.ts`). */
  readonly sharesLoops?: LoopSharing;
}

/** For threads: waking one that sleeps costs as much as some ten thousand instructions. */
export const THREAD_SHARING: LoopSharing = { leastWork: 200_000 };

/** Throws a `CCompileError` for a program the frontend refuses; any other error is a fault of the compiler. */
export function compileC(
  source: CSource,
  { sharesLoops, ...options }: CCompileOptions = {},
): Uint8Array {
  const { input, memorySize, segments, hosts } = cProgram(source, options);
  const controls = sharesLoops && { sharesLoops };
  const program = compileSourceProgram(input, source.name, "linear", {
    memorySize,
    controls,
  });
  const system = hosts.map((stub) => ({ ...stub, module: WASI }));
  const module = toAddressedCommand(program, {
    hosts: [...system, ...launchStubs(program)],
    segments,
  });
  shareLoopsWithHost(module);
  return emitBinary(module);
}
