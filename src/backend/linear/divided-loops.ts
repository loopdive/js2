// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9566) The functions that run some passes of a loop (`ir/passes/divide-loops.ts`) become functions that run them
// together with helper threads. A helper has a module of its own with those functions and what they call, so the program's
// module needs nothing from its host and runs as well without helpers.

import { HELP, HELPERS_IMPORT } from "../../shared/contracts/loop-helpers-abi.js";
import type { Instr } from "../../wasm/model/instructions.js";
import { walkInstructionDag } from "../../wasm/model/instruction-walk.js";
import type { FuncTypeDef, MemoryDef, WasmFunction } from "../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { rewriteBodies } from "../../wasm/physical/started-module.js";
import { call, I32, i32 } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";
import { helpOnce, JOB_LOCALS, type PassesFunction, runWithHelpers, takePasses } from "./shared-job.js";

type Program = Pick<PhysicalModuleStorage, "types" | "functions">;

/** What only the program's own thread may do, because other threads have globals of their own. */
const OWN_THREAD = /^global\.|^memory\.grow$|_indirect$|^throw/;

const NAMED_LOCALS = JOB_LOCALS.map((type, local) => ({ name: `l${local}`, type }));

/** The functions `start` and what they call, or nothing if a helper cannot run all that. */
function selfContained(functions: readonly WasmFunction[], start: readonly number[]): readonly number[] | undefined {
  const reached = new Set(start);
  let allowed = true;
  for (const index of reached)
    walkInstructionDag(functions[index]!.body, (instr) => {
      if (instr.op === "call" || instr.op === "return_call") reached.add(instr.funcIdx);
      allowed &&= !OWN_THREAD.test(instr.op);
    });
  return allowed ? [...reached] : undefined;
}

/**
 * Has helpers run passes of the loops that `functions` marks, and answers the ones that `sink` got for it. Where they
 * cannot, the function answers 0, and the old loop runs. `program` lists the functions as they are at any time.
 */
export function handOutPasses(
  functions: WasmFunction[],
  program: () => Program,
  sink: ModuleSink,
): readonly PassesFunction[] {
  const shares: PassesFunction[] = [];
  functions.forEach((fn, index) => {
    const { types, functions: all } = program();
    if (!fn.runsLoopPasses) return;
    if (!selfContained(all, [index])) {
      functions[index] = { ...fn, locals: [], body: [i32(0)] };
      return;
    }
    const { params } = types[fn.typeIdx] as FuncTypeDef;
    const locals = fn.locals.map(({ type }) => type);
    const share = { index: sink.helper(`__passes_${index}`, params, [I32], locals, () => fn.body), params };
    functions[index] = {
      ...fn,
      locals: NAMED_LOCALS,
      body: runWithHelpers(sink, share, shares.length, params.length),
    };
    shares.push(share);
  });
  return shares;
}

/** The module of a helper, for a program with `memory`. */
export function helperModule(
  { types, functions }: Program,
  shares: readonly PassesFunction[],
  sink: ModuleSink,
  memory: MemoryDef,
): Partial<PhysicalModuleStorage> {
  const take = takePasses(sink);
  const kept = selfContained(functions, [take, ...shares.map(({ index }) => index)])!;
  const position = new Map(kept.map((index, at) => [index, at]));
  const renumbered = (body: readonly Instr[]): Instr[] =>
    body.map((instr) =>
      instr.op === "call" || instr.op === "return_call"
        ? { ...instr, funcIdx: position.get(instr.funcIdx)! }
        : rewriteBodies(instr, renumbered),
    );
  const help: WasmFunction = {
    name: HELP,
    typeIdx: types.length,
    locals: NAMED_LOCALS,
    body: helpOnce(take, shares),
    exported: true,
  };
  return {
    types: [...types, { kind: "func", params: [], results: [I32] }],
    imports: [{ module: HELPERS_IMPORT, name: "memory", desc: { kind: "memory", ...memory } }],
    functions: [...kept.map((index) => functions[index]!), help].map((fn) => ({ ...fn, body: renumbered(fn.body) })),
    exports: [{ name: HELP, desc: { kind: "func", index: kept.length } }],
  };
}
