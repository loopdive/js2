// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9466) The functions whose memory can go when they return, because nothing refers to it any more. Neither such a
// function nor one that it calls
// - puts a reference anywhere but into a new object, and the function returns none;
// - is left by an exception or a tail call, which would not come past its end;
// - has a loop of the program: that gives its own memory back, and its regions and collections must not lose any of it
//   without being told (`memory-regions.ts`). A recursive function (#10017) that returns a reference is the same;
// - makes a record that may be in an older block (#9205, #9568), which would go on referring to what goes here.

import { someInstruction } from "../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import type { CallGraph } from "./call-graph.js";
import type { DeclaredTypes } from "./declared-types.js";
import type { FreeRecords } from "./free-records.js";
import { storesIn } from "./kept-objects.js";

export function tidyFunctions(
  program: PhysicalModuleStorage<NeutralInstr>,
  types: DeclaredTypes,
  calls: CallGraph,
  free: FreeRecords,
  recursive: ReadonlySet<number>,
): ReadonlySet<number> {
  const indices = program.functions.map((_, index) => index);
  const returnsReference = (index: number): boolean =>
    types.signature(program.functions[index]!.typeIdx).results.some((type) => types.isReference(type));
  const untidy = calls.reaching(
    indices.filter((index) => {
      const { body } = program.functions[index]!;
      return (
        (recursive.has(index) && returnsReference(index)) ||
        someInstruction(body, (instr) => isUntidy(instr, free)) ||
        storesIn(body, program, types).some(({ creates }) => !creates)
      );
    }),
  );
  return new Set(indices.filter((index) => !untidy.has(index) && !returnsReference(index)));
}

function isUntidy(instr: NeutralInstr, free: FreeRecords): boolean {
  switch (instr.op) {
    case "throw":
    case "try_table":
    case "return_call":
    case "function.tail_call":
      return true;
    case "loop":
      return instr.ofProgram === true;
    case "record.new":
      return free.mayServe(instr);
    default:
      return false;
  }
}
