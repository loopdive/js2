// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9479) The arms that branches usually take, for what looks at the usual way through a loop only. */
import type { RareArm } from "../../wasm/model/instructions.js";
import { isBranch } from "../core/node-questions.js";
import { nestedBuffers, type IrInstr, type IrInstrIf, type IrInstrIfStmt } from "../core/nodes.js";

export type IrBranch = IrInstrIf | IrInstrIfStmt;

/** The arm of `branch` that it usually takes. */
export function usualArm(branch: IrBranch) {
  const holds = rareArmOf(branch) !== "then";
  const value = branch.kind === "if" ? (holds ? branch.thenValue : branch.elseValue) : undefined;
  return { holds, instrs: holds ? branch.then : branch.else, value };
}

/** The arm throws, or ends the program with an operation that js2 has no code for. */
const stops = (arm: readonly IrInstr[]): boolean =>
  arm.some((instr) => instr.kind === "throw" || (instr.kind === "intrinsic" && instr.id === "js.value.unsupported"));

const rareArmOf = (branch: IrBranch): RareArm | undefined =>
  branch.rare ?? (stops(branch.then) ? "then" : stops(branch.else) ? "else" : undefined);

export const hasRareArm = (instr: IrInstr): instr is IrBranch => isBranch(instr) && rareArmOf(instr) !== undefined;

/** The instructions of `buffer` and of its usual arms, each arm in front of its branch. */
export const usualSteps = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
  buffer.flatMap((instr) => (hasRareArm(instr) ? [...usualSteps(usualArm(instr).instrs), instr] : instr));

/** Those and all that is inside of the other branches, but for rare arms. */
export const usualParts = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
  usualSteps(buffer).flatMap((step) =>
    hasRareArm(step) ? step : [step, ...nestedBuffers(step).flatMap((inner) => usualParts(inner))],
  );
