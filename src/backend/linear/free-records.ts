// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9205) The records that a function made and that nothing reaches any more, one list for each type (`heap.ts`).

import { walkInstructionDag } from "../../wasm/model/instruction-walk.js";
import type { Instr } from "../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import { i32, I32, readGlobal, writeGlobal } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";

interface FreeList {
  /** `[] -> [address]` of the first record, or 0. */
  readonly read: Instr;
  readonly write: Instr;
}

export class FreeRecords {
  readonly #lists = new Map<number, FreeList>();

  /** The lists are there from the start, because the code that empties them is written before all of the program is. */
  constructor(sink: ModuleSink, functions: readonly { readonly body: readonly NeutralInstr[] }[]) {
    for (const { body } of functions)
      walkInstructionDag(body, (instr) => {
        if (instr.op !== "record.new" || !instr.isTemporary || this.#lists.has(instr.type)) return;
        const index = sink.addGlobal({ name: `__free_${instr.type}`, type: I32, mutable: true, init: [i32(0)] });
        this.#lists.set(instr.type, { read: readGlobal(index), write: writeGlobal(index) });
      });
  }

  of(type: number): FreeList {
    return this.#lists.get(type)!;
  }
  /** `[] -> []`: forget all of them. */
  clear(): Instr[] {
    return [...this.#lists.values()].flatMap(({ write }) => [i32(0), write]);
  }
}
