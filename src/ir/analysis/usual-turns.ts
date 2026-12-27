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
import { isBranch } from "../core/node-questions.js";
import {
  directUses,
  forEachInstrDeep,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrInstrIfStmt,
  type IrValueId,
} from "../core/nodes.js";
import { isWordOperator } from "../core/number-operators.js";
import { asVal, type IrType } from "../core/types.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { readingOf, usersIn } from "../packed/reading.js";
import type { Users } from "../packed/users.js";
import { effectsOf, writesMemory, type IrEffects } from "./effects.js";
import { leastFixpointOfQuestions } from "./least-fixpoint.js";
import { hidesSlotUses, isIrLoop, type IrLoop } from "./slot-ssa.js";
import { definitionsOf } from "./value-ranges.js";
import { irValueTypes, forEachInstr } from "./value-types.js";
import { isArithmetic } from "./word-operations.js";

type IrBranch = IrInstrIf | IrInstrIfStmt;

export interface UsualTurns {
  /** The instructions of a turn behind the condition of the loop. */
  readonly body: readonly IrInstr[];
  /** The slots that a turn writes and that something reads after it, by the type that they are read with. */
  readonly kept: ReadonlyMap<number, IrType>;
  /** Those of `kept` that have to begin with an int32. */
  readonly integers: ReadonlySet<number>;
  /** The copy asks, behind the usual arm of `branch`, whether its answer is an int32: only the low bits of it count. */
  readonly testsAnswer: (branch: IrBranch) => boolean;
}

/** The arm of `branch` that it usually takes. */
export function usualArm(branch: IrBranch) {
  const holds = branch.rare !== "then";
  const value = branch.kind === "if" ? (holds ? branch.thenValue : branch.elseValue) : undefined;
  return { holds, instrs: holds ? branch.then : branch.else, value };
}

export const hasRareArm = (instr: IrInstr): instr is IrBranch => isBranch(instr) && instr.rare !== undefined;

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
  const isKey = (read: IrValueId): boolean =>
    uses.usersOf(read).some((user) => user.kind === "unary" && user.op === "i32.trunc_sat_f64_s");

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
    if (!hasUsualTurn(loop) || !canStartOver(loop.cond, body, testsAnswer, effects)) return undefined;
    const { written, entering, reads } = slotsOfTurn([...loop.cond, ...body]);
    const kept = new Map<number, IrType>();
    for (const slot of written) {
      const [read] = entering.get(slot) ?? uses.readsOf(slot).filter((each) => !reads.has(each));
      if (read !== undefined) kept.set(slot, types.get(read)!);
    }
    if ([...kept.keys()].some((slot) => fn.slots![slot]!.stringBuilder)) return undefined;
    const isNumber = (slot: number): boolean => uses.isPlainSlot(slot);
    const numbers = [...kept.keys()].filter((slot) => isNumber(slot) && entering.has(slot));
    const carries = numbers.filter((slot) => entering.get(slot)!.some(isCarry) && !growsIn(slot));
    if (carries.length === 0) return undefined;
    const keys = numbers.filter((slot) => entering.get(slot)!.some(isKey));
    return { body, kept, integers: new Set([...carries, ...keys]), testsAnswer };
  };
}

/** Where a function uses its values and its slots. */
class TurnUses {
  private readonly packed: PackedFunction;
  private readonly uses: Users;
  private readonly isPassed: Uint8Array;

  constructor(fn: IrFunction) {
    this.packed = readingOf(fn);
    this.uses = usersIn(fn);
    this.isPassed = new Uint8Array(this.packed.allValues);
    this.packed.forEachTerminatorUse((value) => (this.isPassed[value] = 1));
  }

  usersOf(value: IrValueId): readonly IrInstr[] {
    return Array.from(this.uses.users.of(value), (user) => this.packed.sources[user]!);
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
    return this.isPassed[value] === 1;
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
 * Whether a turn of its usual arms can be given up at each test, as if it had not begun: up to the last test it only
 * reads and writes slots. The tests are those in front of a usual arm, those of its answer behind it, and the condition of
 * the loop.
 */
function canStartOver(
  cond: readonly IrInstr[],
  body: readonly IrInstr[],
  testsAnswer: UsualTurns["testsAnswer"],
  effects: Map<IrInstr, IrEffects>,
): boolean {
  let hasStored = false;
  const canLeave = (): boolean => !hasStored;
  const visit = (buffer: readonly IrInstr[]): boolean =>
    buffer.every((instr) => {
      if (hasRareArm(instr)) return canLeave() && visit(usualArm(instr).instrs) && (canLeave() || !testsAnswer(instr));
      if (instr.kind === "slot.write") return true;
      const own = effectsOf(instr, effects);
      if (own.control || own.throws || own.creates || own.allSlots || own.writeSlots.size > 0) return false;
      let allocates = false;
      forEachInstrDeep(instr, ({ alloc }) => (allocates ||= alloc !== undefined));
      hasStored ||= writesMemory(own);
      return !allocates && own.writes !== "any";
    });
  return visit(cond) && canLeave() && visit(body);
}

/** The slots that a turn writes, and the reads that see what they held before it. */
function slotsOfTurn(turn: readonly IrInstr[]) {
  const written = new Set<number>();
  const entering = new Map<number, IrValueId[]>();
  const reads = new Set<IrValueId>();
  /** Written on every way to here. */
  const settled = new Set<number>();
  for (const instr of turn) {
    forEachInstrDeep(instr, (nested) => {
      if (nested.kind === "slot.write") written.add(nested.slotIndex);
      if (nested.kind !== "slot.read") return;
      reads.add(nested.result!);
      if (settled.has(nested.slotIndex)) return;
      const seen = entering.get(nested.slotIndex);
      if (seen) seen.push(nested.result!);
      else entering.set(nested.slotIndex, [nested.result!]);
    });
    if (instr.kind === "slot.write") settled.add(instr.slotIndex);
  }
  return { written, entering, reads };
}
