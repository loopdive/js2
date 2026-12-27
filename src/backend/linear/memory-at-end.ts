// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What a function does with the memory that it and its calls have allocated, when it ends.

import { strongComponents } from "../../shared/contracts/strong-components.js";
import { someInstruction } from "../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import type { AllocatingCode } from "./allocating-code.js";
import type { CallGraph } from "./call-graph.js";
import type { DeclaredTypes } from "./declared-types.js";

type ProgramFunction = PhysicalModuleStorage<NeutralInstr>["functions"][number];

/**
 * (#9466) All of it goes, or (#10157) what is still in use stays, once the heap has grown enough. (#10017) In a recursion
 * the same memory passes many ends, so that has a rule of its own.
 */
export type MemoryAtEnd = "gives back" | "collects" | "collects in recursion";

/**
 * What each function does that does anything. Only those lowered from source collect: the functions of the program, and
 * those that the runtime has in JavaScript, such as the one behind `JSON.stringify`. The others allocate little.
 */
export function memoryAtEnds(
  program: PhysicalModuleStorage<NeutralInstr>,
  types: DeclaredTypes,
  calls: CallGraph,
  tidy: ReadonlySet<number>,
  allocating: AllocatingCode,
): ReadonlyMap<number, MemoryAtEnd> {
  const recursive = recursiveFunctions(program, calls);
  const large = withMuchMemory(program, types, calls, allocating, recursive);
  const atEnd = ({ body }: ProgramFunction, index: number): MemoryAtEnd | undefined => {
    if (!allocating.has(body)) return undefined;
    if (tidy.has(index)) return "gives back";
    return recursive.has(index) ? "collects in recursion" : large.has(index) ? "collects" : undefined;
  };
  return new Map(
    program.functions.flatMap((fn, index) => {
      const answer = atEnd(fn, index);
      return answer ? [[index, answer] as const] : [];
    }),
  );
}

/**
 * The functions that lead back to themselves by the calls their code names. A call of a function value does not count: it
 * may reach every function, and all of them would look at the memory then.
 */
function recursiveFunctions(program: PhysicalModuleStorage<NeutralInstr>, calls: CallGraph): ReadonlySet<number> {
  const callees = program.functions.map(({ body }) => calls.calls(body).functions);
  const cycles = strongComponents(callees.keys(), (index) => callees[index]!).filter(
    ([first, ...others]) => others.length > 0 || callees[first!]!.has(first!),
  );
  return new Set(cycles.flat().filter((index) => program.functions[index]!.ofProgram));
}

/**
 * The functions that may have built something large that nobody needs behind their end: the recursive ones, those with a
 * loop that allocates, because the loop looks only at what its passes made, and those that call one of these by its name
 * and get an object from it.
 */
function withMuchMemory(
  program: PhysicalModuleStorage<NeutralInstr>,
  types: DeclaredTypes,
  calls: CallGraph,
  allocating: AllocatingCode,
  recursive: ReadonlySet<number>,
): ReadonlySet<number> {
  const loops = ({ ofProgram, body }: ProgramFunction): boolean =>
    ofProgram === true &&
    someInstruction(body, (instr) => instr.op === "loop" && instr.ofProgram === true && allocating.has(instr.body));
  const found = new Set([...recursive, ...program.functions.flatMap((fn, index) => (loops(fn) ? [index] : []))]);
  // The set grows while the loop runs, and a loop over a set comes to what was added.
  for (const index of found)
    if (types.returnsReference(program.functions[index]!.typeIdx))
      for (const caller of calls.callers(index)) if (program.functions[caller]!.ofProgram) found.add(caller);
  return found;
}
