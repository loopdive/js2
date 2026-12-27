// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9379) The fields that hold the same value in every pass of a loop, above all the elements of a list. Here all
// objects lie in one memory, where an engine or LLVM must assume that a write to an element changes the field as well.
// It would read the address of the elements again in every pass and make no vector code of the loop.

import { rememberedByCode } from "../../wasm/model/code-answers.js";
import { walkInstructionDag } from "../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { type CallGraph, type FunctionSet, mayReach } from "./call-graph.js";
import type { DeclaredTypes } from "./declared-types.js";
import { assignedIn } from "./local-facts.js";

interface Field {
  readonly type: number;
  readonly field: number;
}
/** A field of the record that a variable refers to. */
export interface FieldOfLocal extends Field {
  readonly local: number;
}
interface Writers {
  readonly field: Field;
  readonly functions: FunctionSet;
}
export type WriterAnswers = readonly { readonly field: Field; readonly isWritten: boolean }[];
export const keyOfField = ({ local, type, field }: FieldOfLocal): string => `${local}:${type}:${field}`;

export class LoopFields {
  readonly #types: DeclaredTypes;
  readonly #calls: CallGraph;
  /** What each function writes itself. */
  readonly #written: readonly (readonly Field[])[];
  readonly #writers = new Map<string, Writers>();

  constructor(program: PhysicalModuleStorage<NeutralInstr>, types: DeclaredTypes, calls: CallGraph) {
    this.#types = types;
    this.#calls = calls;
    this.#written = program.functions.map(({ body }) => writesIn(body));
  }

  /**
   * The fields that the loop reads from variables, if neither a variable nor its field changes in the loop. One more
   * than are read does no harm.
   */
  constant(loop: readonly NeutralInstr[]): readonly FieldOfLocal[] {
    const reads = new Map<string, FieldOfLocal>();
    const assigned = assignedIn(loop);
    let before: NeutralInstr | undefined;
    walkInstructionDag(loop, (instr) => {
      if (instr.op === "record.get" && before?.op === "local.get") {
        const read = { local: before.index, type: instr.type, field: instr.field };
        reads.set(keyOfField(read), read);
      }
      before = instr;
    });
    const candidates = [...reads.values()].filter(({ local }) => !assigned.has(local));
    if (!candidates.length) return [];
    const written = writesIn(loop);
    const calls = this.#calls.calls(loop);
    return candidates.filter(
      (read) =>
        !this.#types.record(read.type).fields[read.field]!.mutable ||
        !(this.#hasWriteTo(written, read) || mayReach(calls, this.#writersOf(read))),
    );
  }

  /** The functions that may write the field, themselves or through what they call. */
  #writersOf(read: Field): FunctionSet {
    const key = `${read.type}:${read.field}`;
    let writers = this.#writers.get(key);
    if (!writers) {
      const direct = this.#written.flatMap((fields, index) => (this.#hasWriteTo(fields, read) ? [index] : []));
      this.#writers.set(key, (writers = { field: read, functions: this.#calls.reaching(direct) }));
    }
    return writers.functions;
  }
  /** The fields that were asked for so far, and whether anything writes them. */
  get answers(): WriterAnswers {
    return [...this.#writers.values()].map(({ field, functions }) => ({ field, isWritten: !functions.isEmpty }));
  }
  /**
   * Whether the answers for a library are the same here. A function of the library reaches one of the program only by
   * calling a function value, and that counts as a call of every function: so it matters whether there is a writer, not
   * which one.
   */
  agrees(answers: WriterAnswers): boolean {
    return answers.every(
      ({ field, isWritten }) => this.#written.some((fields) => this.#hasWriteTo(fields, field)) === isWritten,
    );
  }
  /** An object of one type is seen as another only if one of the two is a subtype of the other. */
  #hasWriteTo(fields: readonly Field[], { type, field }: Field): boolean {
    return fields.some(
      (write) =>
        write.field === field && (this.#types.isSubtype(write.type, type) || this.#types.isSubtype(type, write.type)),
    );
  }
}

const writesIn = rememberedByCode((code: readonly NeutralInstr[]): readonly Field[] => {
  const fields: Field[] = [];
  walkInstructionDag(code, (instr) => {
    if (instr.op === "record.set") fields.push(instr);
  });
  return fields;
});
