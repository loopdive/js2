// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { WasmEncoder } from "../../src/emit/encoder.js";
import { CodeWriter } from "../../src/emit/instr-encoding.js";
import type { LoweredInstr } from "../../src/wasm/model/neutral-instructions.js";
import { PackedCode } from "../../src/wasm/physical/packed-code.js";

/** Encodes one instruction: its opcode, then its immediates. */
export function encodeInstr(instr: LoweredInstr, enc: WasmEncoder): void {
  const code = new PackedCode(false, "gc", 1);
  new CodeWriter(code, enc).write(code.pack([instr]));
}
