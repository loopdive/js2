// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9479) Which loops carry an integer from turn to turn through a sum, and what a turn of theirs usually does.
 *
 *     while (--n >= 0) { l = p * a[i++] + b[j] + c; c = (l >> 28) + q * h; b[j++] = l & 0xfffffff; }
 *
 * Nothing proves that `c`, `i` and `j` start as integers, or that an element is one, so each turn computes in f64 and
 * converts its sum to an int32, which the next turn waits for. The turns of a copy that begins with integers, and that is
 * left at the first element that is none, have ranges, and `narrowIntegers` computes them without an f64.
 */
import { directUses, forEachInstrDeep, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import { isWordOperator } from "../core/number-operators.js";
import { asVal, type IrType } from "../core/types.js";
import { usersIn } from "../packed/reading.js";
import type { Users } from "../packed/users.js";
import type { IrEffects } from "./effects.js";
import { instructionsUsing } from "./function-uses.js";
import { steadyStepsOf } from "./steady-steps.js";
import { leastFixpointOfQuestions } from "./least-fixpoint.js";
import { hidesSlotUses, isIrLoop, type IrLoop } from "./slot-ssa.js";
import { hasRareArm, usualParts, usualSteps, type IrBranch } from "./usual-arms.js";
import { definitionsOf } from "./value-ranges.js";
import { irValueTypes, forEachInstr } from "./value-types.js";
import { isArithmetic } from "./word-operations.js";
import { workBehindTests } from "./work-behind-tests.js";

export interface UsualTurns {
  /** The instructions of a turn behind the condition of the loop. */
  readonly body: readonly IrInstr[];
  /** The number of instructions of a turn. */
  readonly size: number;
  /** The slots that a turn writes and that something reads after it, by the type that they are read with. */
  readonly kept: ReadonlyMap<number, IrType>;
  /** The slots that an arm of a branch writes, and that something reads, by the type that they are read with. */
  readonly inArms: ReadonlyMap<number, IrType>;
  /** Those of `kept` that have to begin with an int32, for the sum of which only the low 32 bits count. */
  readonly carries: ReadonlySet<number>;
  /** Those of `kept` that have to begin with an integer of 31 bits, as they lead to the index of an element. */
  readonly keys: ReadonlySet<number>;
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

/** Answers for the loops of `fn`, or nothing where none has a rare arm or `fn` touches slots that it does not name. */
export function usualTurnsIn(fn: IrFunction): ((loop: IrLoop) => UsualTurns | undefined) | undefined {
  if (fn.asyncPlan || !holdsUsualTurn(fn) || hidesSlotUses(fn)) return undefined;
  const uses = new TurnUses(fn);
  const defs = definitionsOf(fn);
  const types = irValueTypes(fn);
  const effects = new Map<IrInstr, IrEffects>();
  const endsInWord = wordEnds(uses);

  /** A value that comes into the turn is added up, and only the low bits of the sum count. */
  const isCarry = (read: IrValueId): boolean =>
    uses.usersOf(read).some((user) => isArithmetic(user) && endsInWord(user.result!));
  const testsAnswer = (branch: IrBranch): boolean =>
    branch.kind === "if" && asVal(branch.resultType!)?.kind === "f64" && endsInWord(branch.result!);
  /** A value says which element of a vector is asked for, or how to get to the next one. */
  const isKey: (value: IrValueId) => boolean = leastFixpointOfQuestions()((value: IrValueId) =>
    uses.usersOf(value).some((user) => {
      if (user.kind === "slot.write") return uses.readsOf(user.slotIndex).some(isKey);
      if (user.kind === "vec.get" || user.kind === "vec.set") return user.index === value;
      return (user.kind === "unary" || isArithmetic(user)) && isKey(user.result!);
    }),
  );

  /** Each turn adds to what the slot holds, so nothing in the turn bounds it. */
  const growsIn = (slot: number): boolean => {
    const summands = new Set(uses.writesOf(slot));
    for (const summand of summands) {
      const def = defs.get(summand);
      if (def?.kind === "slot.read" && def.slotIndex === slot) return true;
      const from =
        def?.kind === "slot.read" ? uses.writesOf(def.slotIndex) : def && isArithmetic(def) && directUses(def);
      if (from) for (const value of from) summands.add(value);
    }
    return false;
  };

  return (loop) => {
    if ((loop.kind === "while.loop" && loop.postCond) || loop.params?.length) return undefined;
    const body = bodyOf(loop);
    const behindTests = hasUsualTurn(loop) ? workBehindTests(loop, body, testsAnswer, effects) : undefined;
    if (!behindTests) return undefined;
    const turn = [...loop.cond, ...body];
    const { written, inArms, entering, reads } = slotsOfTurn(turn);
    const kept = new Map<number, IrType>();
    for (const slot of written) {
      const [read] = entering.get(slot) ?? uses.readsOf(slot).filter((each) => !reads.has(each));
      if (read !== undefined) kept.set(slot, types.get(read)!);
    }
    if ([...kept.keys()].some((slot) => fn.slots![slot]!.stringBuilder)) return undefined;
    const isNumber = (slot: number): boolean => uses.isPlainSlot(slot);
    const numbers = [...kept.keys()].filter((slot) => isNumber(slot) && entering.has(slot));
    const carries = new Set(numbers.filter((slot) => entering.get(slot)!.some(isCarry) && !growsIn(slot)));
    const leading = [...kept.keys()].filter((slot) => entering.get(slot)?.some(isKey));
    if (carries.size === 0 && leading.length === 0) return undefined;
    const keys = new Set(leading.filter((slot) => isNumber(slot) && !carries.has(slot)));
    const parts = usualParts(turn);
    const steady = steadyStepsOf(usualSteps(turn), parts, written, effects);
    const readTypes = [...inArms].flatMap((slot): [number, IrType][] => {
      const [read] = uses.readsOf(slot);
      return read === undefined ? [] : [[slot, types.get(read)!]];
    });
    return {
      body,
      size: parts.length,
      kept,
      inArms: new Map(readTypes),
      behindTests,
      steady,
      carries,
      keys,
      testsAnswer,
    };
  };
}

/** Where a function uses its values and its slots. */
class TurnUses {
  /** The instructions that use a value. */
  readonly usersOf: (value: IrValueId) => readonly IrInstr[];
  private readonly uses: Users;

  constructor(fn: IrFunction) {
    this.usersOf = instructionsUsing(fn);
    this.uses = usersIn(fn);
  }

  readsOf(slot: number): readonly IrValueId[] {
    return [...this.uses.reads.of(slot)] as IrValueId[];
  }

  /** What is written to `slot`, which is told of a plain slot only. */
  writesOf(slot: number): readonly IrValueId[] {
    return this.isPlainSlot(slot) ? ([...this.uses.writes.of(slot)] as IrValueId[]) : [];
  }

  /** The slot is an f64, and only its reads and writes touch it. */
  isPlainSlot(slot: number): boolean {
    return this.uses.isPlainSlot[slot] === 1;
  }

  /** A block hands `value` on, to its successor or to the caller. */
  isPassedOn(value: IrValueId): boolean {
    return this.uses.isPassedOn[value] === 1;
  }
}

/** What reads a number and computes no other one from it. */
type LastUser = IrInstr | "terminator";

/** Whether a number is read as the low 32 bits of it, or of a sum or a product of it, and as nothing else. */
function wordEnds(uses: TurnUses): (number: IrValueId) => boolean {
  const solved = leastFixpointOfQuestions();
  const isWordUse = (user: LastUser): boolean =>
    user !== "terminator" && user.kind === "binary" && isWordOperator(user.op);
  /** Whether one of the last users of a number is `asked` for. */
  const reaching = (asked: (user: LastUser) => boolean): ((number: IrValueId) => boolean) => {
    const reaches: (number: IrValueId) => boolean = solved((number: IrValueId): boolean => {
      if (uses.isPassedOn(number) && asked("terminator")) return true;
      return uses.usersOf(number).some((user) => {
        if (isArithmetic(user)) return reaches(user.result!);
        const isKept = user.kind === "slot.write" && uses.isPlainSlot(user.slotIndex);
        return isKept ? uses.readsOf(user.slotIndex).some(reaches) : asked(user);
      });
    });
    return reaches;
  };
  const reachesWord = reaching(isWordUse);
  const reachesNumber = reaching((user) => !isWordUse(user));
  return (number) => reachesWord(number) && !reachesNumber(number);
}

/** The slots that a turn writes, and the reads that see what they held before it. */
function slotsOfTurn(turn: readonly IrInstr[]) {
  const written = new Set<number>();
  const inArms = new Set<number>();
  const entering = new Map<number, IrValueId[]>();
  const reads = new Set<IrValueId>();
  /** Written on every way to here. */
  const settled = new Set<number>();
  for (const instr of turn) {
    forEachInstrDeep(instr, (nested) => {
      if (nested.kind === "slot.write") (nested === instr ? written : inArms).add(nested.slotIndex);
      if (nested.kind !== "slot.read") return;
      reads.add(nested.result!);
      if (settled.has(nested.slotIndex)) return;
      const seen = entering.get(nested.slotIndex);
      if (seen) seen.push(nested.result!);
      else entering.set(nested.slotIndex, [nested.result!]);
    });
    if (instr.kind === "slot.write") settled.add(instr.slotIndex);
  }
  for (const slot of inArms) written.add(slot);
  return { written, inArms, entering, reads };
}
