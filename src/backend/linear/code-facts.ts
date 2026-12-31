// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10774) What the analyses of the linear backend ask about a piece of code: the body of a function, of a loop or of a
// global. One walk finds all of it.

import { rememberedByCode } from "../../wasm/model/code-answers.js";
import { walkInstructionDag } from "../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";

export interface Field {
  readonly type: number;
  readonly field: number;
}

type Found = ReturnType<typeof factsOf>;
/** All who ask about the code share them, also in the next program, so nobody may change them. */
export type CodeFacts = {
  readonly [Fact in keyof Found]: Found[Fact] extends Set<number> ? ReadonlySet<number> : Readonly<Found[Fact]>;
};

export const factsOf = rememberedByCode((code: readonly NeutralInstr[]) => {
  /** By type and field, so that each is there once. */
  const writtenFields = new Map<string, Field>();
  const facts = {
    /** The functions it calls by name, and those that it calls with an argument that keeps the result (#9133). */
    calls: new Set<number>(),
    keptCalls: new Set<number>(),
    /** It calls a function value. */
    callsValue: false,
    throws: false,
    /** An exception or a tail call may take it past the end of its function, or it catches one. */
    jumps: false,
    /** It gives JavaScript objects back. */
    freesObjects: false,
    /** The bodies of the loops that are from the source. */
    loops: [] as (readonly NeutralInstr[])[],
    /** The types of the records it makes, and among them of those that it gives back itself (#9205). */
    newRecords: new Set<number>(),
    temporaries: new Set<number>(),
    newSequences: new Set<number>(),
    writtenGlobals: new Set<number>(),
    writtenSequences: new Set<number>(),
    /** The functions it makes values of. */
    functionValues: new Set<number>(),
    /** The types it asks a value for. */
    askedTypes: new Set<number>(),
  };
  walkInstructionDag(code, (instr) => {
    switch (instr.op) {
      case "call":
        (instr.keptByArgument ? facts.keptCalls : facts.calls).add(instr.funcIdx);
        return;
      case "return_call":
        facts.calls.add(instr.funcIdx);
        facts.jumps = true;
        return;
      case "function.call":
      case "function.tail_call":
        facts.callsValue = true;
        facts.jumps ||= instr.op === "function.tail_call";
        return;
      case "throw":
      case "try_table":
        facts.jumps = true;
        facts.throws ||= instr.op === "throw";
        return;
      case "loop":
        if (instr.ofProgram) facts.loops.push(instr.body);
        return;
      case "record.new":
        facts.newRecords.add(instr.type);
        if (instr.isTemporary) facts.temporaries.add(instr.type);
        return;
      case "sequence.new":
      case "sequence.new_default":
      case "sequence.new_fixed":
        facts.newSequences.add(instr.type);
        return;
      case "object.temporary":
        facts.freesObjects = true;
        return;
      case "global.set":
        facts.writtenGlobals.add(instr.index);
        return;
      case "record.set":
        writtenFields.set(`${instr.type} ${instr.field}`, { type: instr.type, field: instr.field });
        return;
      case "sequence.set":
      case "sequence.fill":
        facts.writtenSequences.add(instr.type);
        return;
      case "sequence.copy":
        facts.writtenSequences.add(instr.to);
        return;
      case "function.value":
        facts.functionValues.add(instr.function);
        return;
      case "object.is":
      case "object.as":
        facts.askedTypes.add(instr.type);
        return;
    }
  });
  return { ...facts, writtenFields: [...writtenFields.values()] };
});
