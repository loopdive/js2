// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9205) The records that a function made and that nothing reaches any more, one list for each type (`heap.ts`).

import type { Instr } from "../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import { type CodeFacts, factsOf } from "./code-facts.js";
import type { DeclaredTypes } from "./declared-types.js";
import { i32, I32, readGlobal, writeGlobal } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";

interface FreeList {
  /** `[] -> [address]` of the first record, or 0. */
  readonly read: Instr;
  readonly write: Instr;
}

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
    const facts = functions.map(({ body }) => factsOf(body));
    for (const { temporaries } of facts) temporaries.forEach(add);
    this.object = facts.some(({ freesObjects }) => freesObjects)
      ? types.objects().find((type) => types.role(type) === "object")
      : undefined;
    if (this.object !== undefined) add(this.object);
  }

  /** Whether one of the records that code makes may be in an older block. */
  mayServe({ newRecords, temporaries }: CodeFacts): boolean {
    return temporaries.size > 0 || (this.object !== undefined && newRecords.has(this.object));
  }

  of(type: number): FreeList {
    return this.#lists.get(type)!;
  }
  /** `[] -> []`: forget all of them. */
  clear(): Instr[] {
    return [...this.#lists.values()].flatMap(({ write }) => [i32(0), write]);
  }
}
