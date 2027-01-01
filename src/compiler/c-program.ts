// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compile a C program (`packages/frontend-c/`) with the optimizer and the backends of JavaScript programs. The module
 * is a WASI command, whose memory belongs to the program alone.
 */
import { emitBinary } from "../emit/binary.js";
import type { CSource } from "../../packages/frontend-c/src/preprocessor.js";
import { cProgram, type CProgramOptions } from "../../packages/frontend-c/src/program.js";
import { toAddressedCommand } from "../runtime/platform/wasi/addressed-command.js";
import { compileSourceProgram } from "./source-program.js";

/** Throws a `CCompileError` for a program the frontend refuses; any other error is a fault of the compiler. */
export function compileC(source: CSource, options?: CProgramOptions): Uint8Array {
  const { input, memorySize: size, ...program } = cProgram(source, options);
  return emitBinary(toAddressedCommand(compileSourceProgram(input, source.name, "linear", { size }), program));
}
