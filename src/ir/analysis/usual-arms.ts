// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9479) The arms that branches usually take, for what looks at the usual way through a loop only. */
import type { RareArm } from "../../wasm/model/instructions.js";
import { isBranch } from "../core/node-questions.js";
import { labelOf } from "../core/labels.js";
import { type IrInstr, type IrInstrIf, type IrInstrIfStmt, mapNestedBuffers, nestedBuffers } from "../core/nodes.js";
import { instructionsOf } from "./loop-constants.js";
import { labelsSetIn } from "./loop-copies.js";
import type { IrLoop } from "./slot-ssa.js";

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

/** Its other arm, if it has a rare one. */
export const rareArm = (branch: IrBranch): readonly IrInstr[] => (usualArm(branch).holds ? branch.else : branch.then);

/** The instructions of `buffer` and of its usual arms, each arm in front of its branch. */
export const usualSteps = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
  buffer.flatMap((instr) => (hasRareArm(instr) ? [...usualSteps(usualArm(instr).instrs), instr] : instr));

/** Those and all that is inside of the other branches, but for rare arms. */
export const usualParts = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
  usualSteps(buffer).flatMap((step) =>
    hasRareArm(step) ? step : [step, ...nestedBuffers(step).flatMap((inner) => usualParts(inner))],
  );

/** Answers whether an arm in `loop` ends by leaving it. */
export function exitsFrom(loop: IrLoop): (arm: readonly IrInstr[]) => boolean {
  const labels = labelsSetIn(instructionsOf(loop));
  return (arm) => {
    const last = arm.at(-1);
    if (last?.kind === "early.return") return true;
    if (last?.kind !== "br.label") return false;
    return last.label === labelOf(loop) ? last.mode === "break" : !labels.has(last.label);
  };
}

/** (#10764) `loop` with each arm that leaves it as a rare one, because it takes such an arm once at most. */
export function withRareExits(loop: IrLoop): IrLoop {
  const leaves = exitsFrom(loop);
  const marked = (instr: IrInstr): IrInstr => {
    const own = mapNestedBuffers(instr, (buffer) => buffer.map(marked));
    if (!isBranch(own) || rareArmOf(own)) return own;
    const rare = leaves(own.then) ? "then" : leaves(own.else) ? "else" : undefined;
    return rare ? { ...own, rare } : own;
  };
  return mapNestedBuffers(loop, (buffer) => buffer.map(marked)) as IrLoop;
}
