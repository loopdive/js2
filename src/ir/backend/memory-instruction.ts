// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr } from "../../wasm/model/instructions.js";
import { MEMORY_ACCESSES } from "../core/memory-access.js";
import type { IrMemoryInstr } from "../core/nodes.js";

/** The one instruction of WebAssembly that a `memory.*` instruction is, with its operands on the stack. */
export function memoryInstruction(instr: IrMemoryInstr): Instr {
  switch (instr.kind) {
    case "memory.load":
    case "memory.store": {
      if (instr.space) throw new Error(`WebAssembly has no memory of the kind ${instr.space}`);
      const { load, store, align } = MEMORY_ACCESSES[instr.access];
      return { op: instr.kind === "memory.load" ? load : store, align, offset: instr.offset };
    }
    case "memory.bulk":
      return { op: `memory.${instr.operation}` };
    case "memory.grow":
      return { op: "memory.grow" };
  }
}
