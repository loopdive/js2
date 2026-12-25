// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9379) The fields that hold the same value in every pass of a loop, above all the elements of a list. Here all
// objects lie in one memory, where an engine or LLVM must assume that a write to an element changes the field as well.
// It would read the address of the elements again in every pass and make no vector code of the loop.

import { walkInstructionDag } from "../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import type { CallGraph } from "./call-graph.js";
import type { DeclaredTypes } from "./declared-types.js";

interface Field {
  readonly type: number;
  readonly field: number;
}
/** A field of the record that a variable refers to. */
export interface FieldOfLocal extends Field {
  readonly local: number;
}
export const keyOfField = ({ local, type, field }: FieldOfLocal): string => `${local}:${type}:${field}`;

/** What a piece of code may change. */
interface Changes {
  readonly locals: ReadonlySet<number>;
  readonly fields: readonly Field[];
  /** It calls a function value, which may be any function. */
  readonly callsAny: boolean;
}

export class LoopFields {
  readonly #types: DeclaredTypes;
  readonly #calls: CallGraph;
  /** What each function writes itself. */
  readonly #written: readonly (readonly Field[])[];
  readonly #writers = new Map<string, ReadonlySet<number>>();

  constructor(program: PhysicalModuleStorage<NeutralInstr>, types: DeclaredTypes, calls: CallGraph) {
    this.#types = types;
    this.#calls = calls;
    this.#written = program.functions.map(({ body }) => this.#changes(body).fields);
  }

  /** The fields that the loop reads from variables, if neither a variable nor its field changes in the loop. */
  constant(loop: readonly NeutralInstr[]): readonly FieldOfLocal[] {
    const reads = new Map<string, FieldOfLocal>();
    let before: NeutralInstr | undefined;
    walkInstructionDag(loop, (instr) => {
      if (instr.op === "record.get" && before?.op === "local.get") {
        const read = { local: before.index, type: instr.type, field: instr.field };
        reads.set(keyOfField(read), read);
      }
      before = instr;
    });
    if (!reads.size) return [];
    const { locals, fields, callsAny } = this.#changes(loop);
    const callees = [...this.#calls.callees(loop)];
    const mayWrite = (read: Field): boolean => {
      if (!this.#types.record(read.type).fields[read.field]!.mutable) return false;
      if (this.#hasWriteTo(fields, read)) return true;
      const writers = this.#writersOf(read);
      return callsAny ? writers.size > 0 : callees.some((callee) => writers.has(callee));
    };
    return [...reads.values()].filter((read) => !locals.has(read.local) && !mayWrite(read));
  }

  #changes(code: readonly NeutralInstr[]): Changes {
    const locals = new Set<number>();
    const fields: Field[] = [];
    let callsAny = false;
    walkInstructionDag(code, (instr) => {
      if (instr.op === "local.set" || instr.op === "local.tee") locals.add(instr.index);
      else if (instr.op === "record.set") fields.push(instr);
      else if (instr.op === "function.call" || instr.op === "function.tail_call") callsAny = true;
    });
    return { locals, fields, callsAny };
  }

  /** The functions that may write the field, themselves or through what they call. */
  #writersOf(read: Field): ReadonlySet<number> {
    const key = `${read.type}:${read.field}`;
    let writers = this.#writers.get(key);
    if (!writers) {
      const direct = this.#written.flatMap((fields, index) => (this.#hasWriteTo(fields, read) ? [index] : []));
      this.#writers.set(key, (writers = this.#calls.reaching(direct)));
    }
    return writers;
  }
  /** An object of one type is seen as another only if one of the two is a subtype of the other. */
  #hasWriteTo(fields: readonly Field[], { type, field }: Field): boolean {
    return fields.some(
      (write) =>
        write.field === field && (this.#types.isSubtype(write.type, type) || this.#types.isSubtype(type, write.type)),
    );
  }
}
