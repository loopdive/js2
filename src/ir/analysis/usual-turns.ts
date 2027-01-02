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
import { forEachInstrDeep, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import { bufferHasBrLabel, labelOf } from "../core/labels.js";
import { asVal } from "../core/types.js";
import { carriedSlotsIn, type CarriedSlots } from "./carried-slots.js";
import type { IrEffects } from "./effects.js";
import { instructionsOf } from "./loop-constants.js";
import { CopyBudget, sizeOf, valuesReadOutside } from "./loop-copies.js";
import { hidesSlotUses, isIrLoop, type IrLoop } from "./slot-ssa.js";
import { steadyStepsOf } from "./steady-steps.js";
import { exitsFrom, hasRareArm, rareArm, usualParts, usualSteps, withRareExits, type IrBranch } from "./usual-arms.js";
import { forEachInstr } from "./value-types.js";
import { workBehindTests } from "./work-behind-tests.js";

export interface UsualTurns extends CarriedSlots {
  /** The loop, whose way out is a rare arm too: unless it is one of `exits`, the copy leaves in front of it. */
  readonly loop: IrLoop;
  /** The instructions of a turn behind the condition of the loop. */
  readonly body: readonly IrInstr[];
  /** The number of instructions of a turn. */
  readonly size: number;
  /** What a turn does behind its last test: its stores, and what reads after them what they have written. */
  readonly behindTests: ReadonlySet<IrInstr>;
  /** What answers the same in each turn. */
  readonly steady: ReadonlySet<IrInstr>;
  /**
   * The numbers that are the same in each turn and that an index is a multiple of, as `width` in `a[y * width + x]`: from
   * in front of the loop, and of `steady`. The copy begins only if they are int32s.
   */
  readonly factors: { readonly entering: ReadonlySet<IrValueId>; readonly steady: ReadonlySet<IrValueId> };
  /**
   * Whether the copy can make the last test of the condition too. The loop behind it does so where that stores something,
   * or where code behind the loop reads what it computed.
   */
  readonly finishes: boolean;
  /** The rare arms by which a turn leaves the loop, where the copy can take them itself: nothing waits behind the tests. */
  readonly exits: ReadonlySet<readonly IrInstr[]>;
  /** The copy asks, behind the usual arm of `branch`, whether its answer is an int32: only the low bits of it count. */
  readonly testsAnswer: (branch: IrBranch) => boolean;
}

/** The instructions that the ways out of a copy may have together. The others stay with the loop behind it. */
const MAX_EXIT_INSTRS = 60;

/** Those of the rare arms in `steps` that the copy can take itself. Only the loop can go on with the next turn in one. */
function exitsOf(loop: IrLoop, steps: readonly IrInstr[]): readonly (readonly IrInstr[])[] {
  const leaves = exitsFrom(loop);
  const label = labelOf(loop);
  const budget = new CopyBudget(MAX_EXIT_INSTRS);
  return steps
    .filter(hasRareArm)
    .map(rareArm)
    .filter((arm) => leaves(arm) && (label === undefined || !bufferHasBrLabel(arm, label, "continue")))
    .filter((arm) => budget.take(arm.reduce((size, instr) => size + sizeOf(instr), 0)));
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
  const { endsInWord, isKey, slotsOf } = carriedSlotsIn(fn);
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
    const { steady, changing } = steadyStepsOf(steps, { parts, written, testsAnswer }, effects);
    if (dividesLoops && steps.filter(hasRareArm).every((test) => steady.has(test))) return undefined;
    const factors = factorsOf(turn, parts, { steady, changing }, isKey);
    const storesInCondition = usualParts(loop.cond).some((part) => behindTests.has(part));
    const finishes = !storesInCondition && valuesReadOutside(fn, instructionsOf(original)).length === 0;
    const exits = new Set(finishes && behindTests.size === 0 ? exitsOf(loop, steps) : []);
    return { ...slots, loop, body, size: parts.length, behindTests, steady, factors, finishes, exits, testsAnswer };
  };
}

function factorsOf(
  turn: readonly IrInstr[],
  parts: readonly IrInstr[],
  { steady, changing }: ReturnType<typeof steadyStepsOf>,
  isKey: (value: IrValueId) => boolean,
): UsualTurns["factors"] {
  const inside = new Set<IrValueId>();
  for (const instr of turn) forEachInstrDeep(instr, ({ result }) => result !== null && inside.add(result));
  const repeated = new Set(
    [...steady].flatMap(({ kind, result }) =>
      kind === "const" || result === null || changing.has(result) ? [] : [result],
    ),
  );
  const operands = parts.flatMap((part) =>
    part.kind === "binary" && part.op === "f64.mul" && isKey(part.result!) ? [part.lhs, part.rhs] : [],
  );
  return {
    entering: new Set(operands.filter((value) => !inside.has(value))),
    steady: new Set(operands.filter((value) => repeated.has(value))),
  };
}
