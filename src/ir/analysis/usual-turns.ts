// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9479, #10111) Which loops get a copy for their usual turns, and what such a turn does.
 *
 *     while (--n >= 0) { l = p * a[i++] + b[j] + c; c = (l >> 28) + q * h; b[j++] = l & 0xfffffff; }
 *
 * Nothing proves that `c`, `i` and `j` start as integers, or that an element is one, so each turn computes in f64 and
 * converts its sum to an int32, which the next turn waits for. It asks each time too whether `a` has the element, and where
 * its elements are. The turns of a copy that begins with integers, and that is left at the first element that is none or is
 * not there, have ranges, so `narrowIntegers` computes them without an f64, and what never changes is asked once.
 */
import type { IrFunction, IrInstr } from "../core/nodes.js";
import { asVal } from "../core/types.js";
import { carriedSlotsIn, type CarriedSlots } from "./carried-slots.js";
import type { IrEffects } from "./effects.js";
import { hidesSlotUses, isIrLoop, type IrLoop } from "./slot-ssa.js";
import { steadyStepsOf } from "./steady-steps.js";
import { hasRareArm, usualParts, usualSteps, withRareExits, type IrBranch } from "./usual-arms.js";
import { forEachInstr } from "./value-types.js";
import { workBehindTests } from "./work-behind-tests.js";

export interface UsualTurns extends CarriedSlots {
  /** The loop, whose way out is a rare arm too: the copy leaves in front of it, and the loop goes there. */
  readonly loop: IrLoop;
  /** The instructions of a turn behind the condition of the loop. */
  readonly body: readonly IrInstr[];
  /** The number of instructions of a turn. */
  readonly size: number;
  /** What a turn does behind its last test: its stores, and what reads after them what they have written. */
  readonly behindTests: ReadonlySet<IrInstr>;
  /** What answers the same in each turn. */
  readonly steady: ReadonlySet<IrInstr>;
  /** The copy asks, behind the usual arm of `branch`, whether its answer is an int32: only the low bits of it count. */
  readonly testsAnswer: (branch: IrBranch) => boolean;
}

const bodyOf = (loop: IrLoop): readonly IrInstr[] =>
  loop.kind === "for.loop" ? [...loop.body, ...loop.update] : loop.body;

/** Without a rare arm the ranges of the loop itself say as much as those of a copy. */
const hasUsualTurn = (loop: IrLoop): boolean => loop.cond.some(hasRareArm) || bodyOf(loop).some(hasRareArm);

function holdsUsualTurn(fn: IrFunction): boolean {
  let holds = false;
  forEachInstr(fn, (instr) => (holds ||= isIrLoop(instr) && hasUsualTurn(instr)));
  return holds;
}

/**
 * Answers for the loops of `fn`, or nothing where none has a rare arm or `fn` touches slots that it does not name.
 * (#10028) `dividesLoops`: a later pass divides loops between threads, which it can't do with a copy that a test leaves. A
 * loop whose tests all answer the same in each turn stays as it is for that pass, which has them asked in front too.
 */
export function usualTurnsIn(
  fn: IrFunction,
  dividesLoops: boolean,
): ((loop: IrLoop) => UsualTurns | undefined) | undefined {
  if (fn.asyncPlan || !holdsUsualTurn(fn) || hidesSlotUses(fn)) return undefined;
  const { endsInWord, slotsOf } = carriedSlotsIn(fn);
  const effects = new Map<IrInstr, IrEffects>();
  const testsAnswer = (branch: IrBranch): boolean =>
    branch.kind === "if" && asVal(branch.resultType!)?.kind === "f64" && endsInWord(branch.result!);
  return (original) => {
    if ((original.kind === "while.loop" && original.postCond) || original.params?.length) return undefined;
    if (!hasUsualTurn(original)) return undefined;
    const loop = withRareExits(original);
    const body = bodyOf(loop);
    const behindTests = workBehindTests(loop, body, testsAnswer, effects);
    if (!behindTests) return undefined;
    const turn = [...loop.cond, ...body];
    const slots = slotsOf(turn);
    if (!slots || [...slots.kept.keys()].some((slot) => fn.slots![slot]!.stringBuilder)) return undefined;
    const parts = usualParts(turn);
    const written = new Set(parts.flatMap((part) => (part.kind === "slot.write" ? part.slotIndex : [])));
    const steps = usualSteps(turn);
    const steady = steadyStepsOf(steps, { parts, written, testsAnswer }, effects);
    if (dividesLoops && steps.filter(hasRareArm).every((test) => steady.has(test))) return undefined;
    return { ...slots, loop, body, size: parts.length, behindTests, steady, testsAnswer };
  };
}
