// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * How many bytes of the engine's stack a call of a function takes. No engine tells, so this is an estimate, fitted to
 * the depths that V8 reaches. Its first compiler gives a place to every local and to every operand that is there at a
 * call or for a new object. Arguments beyond the registers lie on the stack once more, where the caller put them.
 */
import { nests, walkChildren, walkInstructionDag } from "../model/instruction-walk.js";
import type { NeutralInstr } from "../model/neutral-instructions.js";
import { targetOf } from "./call-targets.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { stackEffects } from "./stack-effect.js";
import { lookAtBody } from "./stored-body.js";
import { physicalFunctionType } from "./validate-module.js";

/** The return address and the registers that an engine saves. */
const FRAME = 72;
const WORD = 8;
/** The arguments that V8 passes in registers: on x64 five objects or integers, and no fewer numbers or on arm64. */
const REGISTERS = 5;

/** The size for each function that `program` defines. */
export function frameSizes(program: PhysicalModuleStorage<NeutralInstr>): readonly number[] {
  const effectOf = stackEffects(program);
  /** The most operands at a call, its own among them, with `below` in front of `body`. */
  const kept = (body: readonly NeutralInstr[], below: number): number => {
    let operands = below;
    let most = 0;
    for (const instr of body) {
      const [taken, left] = effectOf(instr) ?? [0, 0];
      operands = Math.max(below, operands - taken);
      if (instr.op === "record.new" || targetOf(program, instr) !== undefined) most = Math.max(most, operands + taken);
      if (nests(instr)) walkChildren(instr, (children) => (most = Math.max(most, kept(children, operands))));
      operands += left;
    }
    return most;
  };
  return program.functions.map((fn) => {
    const body = lookAtBody(fn);
    const params = physicalFunctionType(program, fn.typeIdx).params.length;
    // About what `countStackDepth` adds to it: the level of the caller, and two more for a `try`.
    let words = 1 + params + Math.max(0, params - REGISTERS) + fn.locals.length + kept(body, 0);
    walkInstructionDag(body, ({ op }) => (words += op === "try_table" ? 2 : 0));
    return FRAME + WORD * words;
  });
}
