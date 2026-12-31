// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which functions the calls of a program may run, by index. */
import { isTailCall, walkInstructionDag } from "../model/instruction-walk.js";
import type { NeutralInstr } from "../model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { importCount, physicalFunctionIndex } from "./validate-module.js";

/** `library`: so many functions at the front are a library's, whose code is not at hand. */
export interface CallingProgram extends PhysicalModuleStorage<NeutralInstr> {
  readonly library?: number;
}

/** Stands for every function that is a value: a call that does not name its function may run any of them, and a library. */
export const VALUES = -1;

export interface Calls {
  readonly all: ReadonlyMap<number, ReadonlySet<number>>;
  /** Those that give up the frame of their caller. */
  readonly tail: ReadonlyMap<number, ReadonlySet<number>>;
}

export function callsOf(program: CallingProgram): Calls {
  const imports = importCount(program, "func");
  const all = new Map([[VALUES, valuesOf(program)]]);
  const tail = new Map<number, Set<number>>();
  program.functions.forEach(({ body }, position) => {
    if (position < (program.library ?? 0)) return;
    all.set(imports + position, callsIn(program, body));
    const replacing = callsIn(program, body, isTailCall);
    if (replacing.size) tail.set(imports + position, replacing);
  });
  return { all, tail };
}

/** What the calls in `body` run, or those of them that `asked` picks. */
export function callsIn(
  program: CallingProgram,
  body: readonly NeutralInstr[],
  asked: (instr: NeutralInstr) => boolean = () => true,
): Set<number> {
  const called = new Set<number>();
  walkInstructionDag(body, (instr) => {
    const target = asked(instr) ? targetOf(program, instr) : undefined;
    if (target !== undefined) called.add(target);
  });
  return called;
}

export function targetOf(program: CallingProgram, instr: NeutralInstr): number | undefined {
  switch (instr.op) {
    case "call":
    case "return_call":
      return nodeOf(program, physicalFunctionIndex(program, instr.funcIdx));
    case "function.call":
    case "function.tail_call":
    case "call_indirect":
    case "return_call_indirect":
      return VALUES;
    default:
      return undefined;
  }
}

/** Whether `instr` names a function of the library. */
export const callsLibrary = (program: CallingProgram, instr: NeutralInstr): boolean =>
  (instr.op === "call" || instr.op === "return_call") && targetOf(program, instr) === VALUES;

function nodeOf(program: CallingProgram, index: number): number {
  if (!program.library) return index;
  const position = index - importCount(program, "func");
  return position >= 0 && position < program.library ? VALUES : index;
}

function valuesOf(program: CallingProgram): Set<number> {
  const values = new Set<number>();
  const collect = (body: readonly NeutralInstr[]) =>
    walkInstructionDag(body, (instr) => {
      if (instr.op === "function.value") values.add(nodeOf(program, physicalFunctionIndex(program, instr.function)));
    });
  for (const { body } of program.functions) collect(body);
  for (const { init } of program.globals) collect(init);
  for (const { funcIndices } of program.elements)
    for (const each of funcIndices) values.add(nodeOf(program, physicalFunctionIndex(program, each)));
  return values;
}
