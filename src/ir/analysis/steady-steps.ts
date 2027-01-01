// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10111) What the usual turns of a loop do with the same result each time, so that a copy of the loop does it once. */
import { directUses, type IrInstr, type IrValueId } from "../core/nodes.js";
import { isBranch, isView } from "../core/node-questions.js";
import { effectsOf, type IrEffects } from "./effects.js";
import { joinMemory, memoryOverlaps, NO_MEMORY } from "./memory-kinds.js";
import { neverFails, receiverOf } from "./speculation.js";
import { hasRareArm, usualArm, type IrBranch } from "./usual-arms.js";

/** All that a usual turn may run, the slots it writes, and the branches behind which the copy asks for an int32. */
interface UsualWork {
  readonly parts: readonly IrInstr[];
  readonly written: ReadonlySet<number>;
  readonly testsAnswer: (branch: IrBranch) => boolean;
}

/** Whether only null, an object of another class or an index that is too large makes `instr` fail, if anything does. */
const needsTest = (instr: IrInstr): boolean =>
  receiverOf(instr) !== undefined || isView(instr) || instr.kind === "vec.get";

/**
 * The instructions of `steps` that answer the same in each turn, and the branches with a rare arm whose test does. They
 * stay in the order of the turn, so what may fail is still behind the test of what it reads from. The answer of a
 * branch that is tested belongs to the turn, where the test is. `changing` has the results that differ from turn to
 * turn: the usual arm of a steady branch can give another one each time.
 *
 * (#11006) The copy tests itself whether an array has the element of a steady read. That may still be a hole, and what is
 * read from the element is only steady in front of all that can end a turn early: `if (k > 3 || !row) break` tests both.
 */
export function steadyStepsOf(
  steps: readonly IrInstr[],
  { parts, written, testsAnswer }: UsualWork,
  effects: Map<IrInstr, IrEffects>,
): { readonly steady: ReadonlySet<IrInstr>; readonly changing: ReadonlySet<IrValueId> } {
  const definitions = new Map(steps.map((instr) => [instr.result!, instr]));
  const stored = parts
    .filter((instr) => !isBranch(instr))
    .reduce((memory, instr) => joinMemory(memory, effectsOf(instr, effects).writes), NO_MEMORY);
  const steady = new Set<IrInstr>();
  const changing = new Set<IrValueId>();
  /** Elements, and what is read from them. */
  const elements = new Set<IrValueId>();
  let mayHaveEnded = false;
  const isSteadyRead = (instr: IrInstr): boolean => {
    if (!neverFails(instr, definitions)) {
      if (!needsTest(instr) || (mayHaveEnded && directUses(instr).some((use) => elements.has(use)))) return false;
    }
    const { reads, readSlots } = effectsOf(instr, effects);
    return !memoryOverlaps(stored, reads) && ![...readSlots].some((slot) => written.has(slot));
  };
  for (const instr of steps) {
    const isTest = hasRareArm(instr);
    const value = isTest ? usualArm(instr).value : undefined;
    const uses = isTest ? [instr.cond] : directUses(instr);
    const isSteady =
      !uses.some((use) => changing.has(use)) && (isTest || (instr.result !== null && isSteadyRead(instr)));
    if (isSteady) steady.add(instr);
    else {
      const { control, throws } = effectsOf(instr, effects);
      mayHaveEnded ||= isTest || control || throws;
    }
    const isOfElement = value === undefined ? uses.some((use) => elements.has(use)) : elements.has(value);
    if (instr.kind === "vec.get" || isOfElement) elements.add(instr.result!);
    if (instr.result !== null && (isTest ? changing.has(value!) || testsAnswer(instr) : !isSteady))
      changing.add(instr.result);
  }
  return { steady, changing };
}
