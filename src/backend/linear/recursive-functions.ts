// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10017) The functions that lead back to themselves by the calls their code names, if they were lowered from source: those
// of the program, and those that the runtime has in JavaScript, such as the one behind `JSON.stringify`. Such calls can
// allocate as much as the passes of a loop, so each looks at the memory when it ends (`memory-regions.ts`). A call of a
// function value does not count: it may reach every function, and all of them would look then.

import { strongComponents } from "../../shared/contracts/strong-components.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import type { CallGraph } from "./call-graph.js";

export function recursiveFunctions(
  program: PhysicalModuleStorage<NeutralInstr>,
  calls: CallGraph,
): ReadonlySet<number> {
  const callees = program.functions.map(({ body }) => calls.calls(body).functions);
  const cycles = strongComponents(callees.keys(), (index) => callees[index]!).filter(
    ([first, ...others]) => others.length > 0 || callees[first!]!.has(first!),
  );
  return new Set(cycles.flat().filter((index) => program.functions[index]!.ofProgram));
}
