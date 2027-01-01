// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compile a Rust program, as rustc's MIR (`packages/frontend-rust/`), with the optimizer and the backends of
 * JavaScript programs. The module is a WASI command, or a library with the functions that the program exports.
 */
import { emitBinary } from "../emit/binary.js";
import type { RustProgram } from "../../packages/frontend-rust/src/mir.js";
import { rustProgram } from "../../packages/frontend-rust/src/program.js";
import { toAddressedCommand } from "../runtime/platform/wasi/addressed-command.js";
import { compileSourceProgram } from "./source-program.js";

/** Throws a `RustCompileError` for a program the frontend refuses; any other error is a fault of the compiler. */
export function compileRust(program: RustProgram, fileName: string): Uint8Array {
  const { input, memorySize: size, ...rest } = rustProgram(program, fileName);
  return emitBinary(toAddressedCommand(compileSourceProgram(input, fileName, "linear", { size }), rest));
}
