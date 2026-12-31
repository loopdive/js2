// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9205) The records that a function made and that nothing reaches any more, one list for each type (`heap.ts`).

import { rememberedByCode } from "../../wasm/model/code-answers.js";
import { walkInstructionDag } from "../../wasm/model/instruction-walk.js";
import type { Instr } from "../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { DeclaredTypes } from "./declared-types.js";
import { i32, I32, readGlobal, writeGlobal } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";

interface FreeList {
  /** `[] -> [address]` of the first record, or 0. */
  readonly read: Instr;
  readonly write: Instr;
}

/** The types of the records that `code` gives back, and whether it gives back JavaScript objects. */
const temporariesIn = rememberedByCode((code: readonly NeutralInstr[]) => {
  const records = new Set<number>();
  let objects = false;
  walkInstructionDag(code, (instr) => {
    if (instr.op === "record.new" && instr.isTemporary) records.add(instr.type);
    objects ||= instr.op === "object.temporary";
  });
  return { records, objects };
});

export class FreeRecords {
  readonly #lists = new Map<number, FreeList>();
  /** The type of the JavaScript objects with properties in the record itself, where some are given back. */
  readonly object: number | undefined;

  /** The lists are there from the start, because the code that empties them is written before all of the program is. */
  constructor(
    sink: ModuleSink,
    types: DeclaredTypes,
    functions: readonly { readonly body: readonly NeutralInstr[] }[],
  ) {
    const add = (type: number): void => {
      if (this.#lists.has(type)) return;
      const index = sink.addGlobal({ name: `__free_${type}`, type: I32, mutable: true, init: [i32(0)] });
      this.#lists.set(type, { read: readGlobal(index), write: writeGlobal(index) });
    };
    const temporaries = functions.map(({ body }) => temporariesIn(body));
    for (const { records } of temporaries) records.forEach(add);
    this.object = temporaries.some(({ objects }) => objects)
      ? types.objects().find((type) => types.role(type) === "object")
      : undefined;
    if (this.object !== undefined) add(this.object);
  }

  /** Whether what `instr` makes may be in an older block. */
  mayServe({ type, isTemporary }: Extract<NeutralInstr, { op: "record.new" }>): boolean {
    return isTemporary === true || type === this.object;
  }

  of(type: number): FreeList {
    return this.#lists.get(type)!;
  }
  /** `[] -> []`: forget all of them. */
  clear(): Instr[] {
    return [...this.#lists.values()].flatMap(({ write }) => [i32(0), write]);
  }
}
