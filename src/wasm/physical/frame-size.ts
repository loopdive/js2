// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * How many bytes of the engine's stack a call of a function takes. No engine tells, so this is an estimate, fitted to
 * the depths that V8 reaches. Its first compiler gives every local a place, and every operand that lies below a call
 * or goes into a new object.
 */
import { nests, walkChildren } from "../model/instruction-walk.js";
import type { NeutralInstr } from "../model/neutral-instructions.js";
import { targetOf } from "./call-targets.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { stackEffects } from "./stack-effect.js";
import { lookAtBody } from "./stored-body.js";
import { physicalFunctionType } from "./validate-module.js";

/** The return address and the registers that an engine saves. */
const FRAME = 72;
const WORD = 8;
const NUMBERS: ReadonlySet<string> = new Set(["i32", "i64", "f32", "f64", "v128"]);

/** The size for each function that `program` defines. */
export function frameSizes(program: PhysicalModuleStorage<NeutralInstr>): readonly number[] {
  const effectOf = stackEffects(program);
  /** The most operands that lie below those of a call, with `below` in front of `body`. */
  const kept = (body: readonly NeutralInstr[], below: number): number => {
    let operands = below;
    let most = 0;
    for (const instr of body) {
      const [taken, left] = effectOf(instr) ?? [0, 0];
      operands = Math.max(below, operands - taken);
      if (instr.op === "record.new") most = Math.max(most, operands + taken);
      else if (targetOf(program, instr) !== undefined) most = Math.max(most, operands);
      if (nests(instr)) walkChildren(instr, (children) => (most = Math.max(most, kept(children, operands))));
      operands += left;
    }
    return most;
  };
  return program.functions.map((fn) => {
    const { typeIdx, locals } = fn;
    const all = [...physicalFunctionType(program, typeIdx).params, ...locals.map(({ type }) => type)];
    const objects = all.filter(({ kind }) => !NUMBERS.has(kind)).length;
    // The second compiler keeps some objects twice: as they came, and as what a test of their type made of them.
    return FRAME + WORD * (all.length + kept(lookAtBody(fn), 0)) + (WORD / 2) * objects;
  });
}
