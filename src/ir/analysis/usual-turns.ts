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
import type { RareArm } from "../../wasm/model/instructions.js";
import { isBranch } from "../core/node-questions.js";
import {
  directUses,
  forEachInstrDeep,
  nestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrInstrIfStmt,
  type IrValueId,
} from "../core/nodes.js";
import { isWordOperator } from "../core/number-operators.js";
import { asVal, type IrType } from "../core/types.js";
import { usersIn } from "../packed/reading.js";
import type { Users } from "../packed/users.js";
import { effectsOf, type IrEffects } from "./effects.js";
import { instructionsUsing } from "./function-uses.js";
import { steadyStepsOf } from "./steady-steps.js";
import { isNumberBox } from "./number-homes.js";
import { leastFixpointOfQuestions } from "./least-fixpoint.js";
import { joinMemory, memoryOverlaps, NO_MEMORY, touchesMemory } from "./memory-kinds.js";
import { hidesSlotUses, isIrLoop, type IrLoop } from "./slot-ssa.js";
import { definitionsOf } from "./value-ranges.js";
import { irValueTypes, forEachInstr } from "./value-types.js";
import { isArithmetic } from "./word-operations.js";

type IrBranch = IrInstrIf | IrInstrIfStmt;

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

/** The arm of `branch` that it usually takes. */
export function usualArm(branch: IrBranch) {
  const holds = rareArmOf(branch) !== "then";
  const value = branch.kind === "if" ? (holds ? branch.thenValue : branch.elseValue) : undefined;
  return { holds, instrs: holds ? branch.then : branch.else, value };
}

const throws = (arm: readonly IrInstr[]): boolean => arm.at(-1)?.kind === "throw";

const rareArmOf = (branch: IrBranch): RareArm | undefined =>
  branch.rare ?? (throws(branch.then) ? "then" : throws(branch.else) ? "else" : undefined);

export const hasRareArm = (instr: IrInstr): instr is IrBranch => isBranch(instr) && rareArmOf(instr) !== undefined;

/** The instructions of `buffer` and of its usual arms, each arm in front of its branch. */
export const usualSteps = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
  buffer.flatMap((instr) => (hasRareArm(instr) ? [...usualSteps(usualArm(instr).instrs), instr] : instr));

/** Those and all that is inside of the other branches, but for rare arms. */
export const usualParts = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
  usualSteps(buffer).flatMap((step) =>
    hasRareArm(step) ? step : [step, ...nestedBuffers(step).flatMap((inner) => usualParts(inner))],
  );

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

/**
 * What a turn of the usual arms does behind its last test, so that it can be given up at each test as if it had not begun:
 * its stores, and what needs them. Nothing where a test needs a store of the same turn, or where a turn does more than read
 * and store. The tests are those in front of a usual arm, those of its answer behind it, and the condition of the loop.
 */
function workBehindTests(
  loop: IrLoop,
  body: readonly IrInstr[],
  testsAnswer: UsualTurns["testsAnswer"],
  effects: Map<IrInstr, IrEffects>,
): ReadonlySet<IrInstr> | undefined {
  const behind = new Set<IrInstr>();
  const values = new Set<IrValueId>();
  const slots = new Set<number>();
  let stored = NO_MEMORY;
  const needsStore = (instr: IrInstr, { reads, writes, readSlots, writeSlots }: IrEffects): boolean =>
    touchesMemory(writes) ||
    memoryOverlaps(reads, stored) ||
    [...readSlots, ...writeSlots].some((slot) => slots.has(slot)) ||
    someInstr(instr, (part) => directUses(part).some((value) => values.has(value)));
  /** The arms may hold tests themselves, as long as nothing is stored in them or in front of them. */
  const visitArms = (branch: IrBranch): boolean =>
    behind.size === 0 && visit(branch.then) && visit(branch.else) && behind.size === 0;
  const visit = (buffer: readonly IrInstr[]): boolean =>
    buffer.every((instr) => {
      if (hasRareArm(instr)) {
        const { instrs, value } = usualArm(instr);
        if (values.has(instr.cond) || !visit(instrs)) return false;
        if (value === undefined || !values.has(value)) return true;
        values.add(instr.result!);
        return !testsAnswer(instr);
      }
      if (isBranch(instr) && someInstr(instr, hasRareArm)) return visitArms(instr);
      if (instr.kind === "slot.write") {
        if (values.has(instr.value)) slots.add(instr.slotIndex);
        else slots.delete(instr.slotIndex);
        return true;
      }
      const own = effectsOf(instr, effects);
      if (own.control || own.throws || own.allSlots || own.writes === "any") return false;
      if (someInstr(instr, isIrLoop)) return false;
      // Nobody can tell a boxed number from another one of the same number, and most are for a rare arm alone.
      if (!isNumberBox(instr) && (own.creates || someInstr(instr, ({ alloc }) => alloc !== undefined))) return false;
      if (!needsStore(instr, own)) return true;
      behind.add(instr);
      if (instr.result !== null) values.add(instr.result);
      for (const slot of own.writeSlots) slots.add(slot);
      stored = joinMemory(stored, own.writes);
      return true;
    });
  return visit(loop.cond) && !values.has(loop.condValue) && visit(body) ? behind : undefined;
}

/** Whether `holds` for the instruction or one inside of it. */
function someInstr(root: IrInstr, holds: (instr: IrInstr) => boolean): boolean {
  let found = false;
  forEachInstrDeep(root, (instr) => (found ||= holds(instr)));
  return found;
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
