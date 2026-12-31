// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9466) The functions whose memory can go when they return, because nothing refers to it any more. Neither such a
// function nor one that it calls
// - puts a reference anywhere but into a new object, and the function returns none;
// - is left by an exception or a tail call, which would not come past its end;
// - has a loop of the program: that gives its own memory back, and its regions and collections must not lose any of it
//   without being told (`memory-regions.ts`);
// - makes a record that may be in an older block (#9205, #9568), which would go on referring to what goes here.

import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import type { CallGraph } from "./call-graph.js";
import type { DeclaredTypes } from "./declared-types.js";
import type { FreeRecords } from "./free-records.js";
import { storesOf } from "./kept-objects.js";

export function tidyFunctions(
  program: PhysicalModuleStorage<NeutralInstr>,
  types: DeclaredTypes,
  calls: CallGraph,
  free: FreeRecords,
): ReadonlySet<number> {
  const untidy = calls.reachingWhere(
    (facts) =>
      facts.jumps ||
      facts.loops.length > 0 ||
      free.mayServe(facts) ||
      storesOf(facts, program, types).some(({ creates }) => !creates),
  );
  const isTidy = ({ typeIdx }: { typeIdx: number }, index: number): boolean =>
    !untidy.has(index) && !types.returnsReference(typeIdx);
  return new Set(program.functions.flatMap((fn, index) => (isTidy(fn, index) ? [index] : [])));
}
