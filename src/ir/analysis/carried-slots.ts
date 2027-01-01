// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9479) Which slots carry something from turn to turn of a loop, and which of them have to hold an integer. */
import { directUses, forEachInstrDeep, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import { isWordOperator } from "../core/number-operators.js";
import type { IrType } from "../core/types.js";
import { usersIn } from "../packed/reading.js";
import type { Users } from "../packed/users.js";
import { instructionsUsing } from "./function-uses.js";
import { leastFixpointOfQuestions } from "./least-fixpoint.js";
import { definitionsOf } from "./value-ranges.js";
import { irValueTypes } from "./value-types.js";
import { isArithmetic } from "./word-operations.js";

export interface WrittenSlots {
  /** The slots that a turn writes and that something reads after it, by the type that they are read with. */
  readonly kept: ReadonlyMap<number, IrType>;
  /** The slots that an arm of a branch writes, and that something reads, by the type that they are read with. */
  readonly inArms: ReadonlyMap<number, IrType>;
}

export interface CarriedSlots extends WrittenSlots {
  /** Those of `kept` that have to begin with an int32, for the sum of which only the low 32 bits count. */
  readonly carries: ReadonlySet<number>;
  /** Those of `kept` that have to begin with an integer of 31 bits, as they lead to the index of an element. */
  readonly keys: ReadonlySet<number>;
}

/** Answers for the turns of the loops of `fn`: nothing for one that neither carries an integer nor leads to an element. */
export function carriedSlotsIn(fn: IrFunction) {
  const uses = new TurnUses(fn);
  const defs = definitionsOf(fn);
  const types = irValueTypes(fn);
  const endsInWord = wordEnds(uses);

  /** A value that comes into the turn is added up, and only the low bits of the sum count. */
  const isCarry = (read: IrValueId): boolean =>
    uses.usersOf(read).some((user) => isArithmetic(user) && endsInWord(user.result!));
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

  const slotsOf = (turn: readonly IrInstr[]): CarriedSlots | undefined => {
    const { entering, kept, inArms } = writtenSlots(turn, types, (slot) => uses.readsOf(slot));
    const thatEnter = (asked: (read: IrValueId) => boolean) =>
      [...kept.keys()].filter((slot) => entering.get(slot)?.some(asked));
    const carries = new Set(thatEnter(isCarry).filter((slot) => uses.isPlainSlot(slot) && !growsIn(slot)));
    const leading = thatEnter(isKey);
    if (carries.size === 0 && leading.length === 0) return undefined;
    const keys = new Set(leading.filter((slot) => uses.isPlainSlot(slot) && !carries.has(slot)));
    return { kept, inArms, carries, keys };
  };
  return { endsInWord, isKey, slotsOf };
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

/** The slots that `turn` writes and that something reads, and the reads in it that see what they held before it. */
export function writtenSlots(
  turn: readonly IrInstr[],
  types: ReadonlyMap<IrValueId, IrType>,
  readsOf: (slot: number) => readonly IrValueId[],
): WrittenSlots & { readonly entering: ReadonlyMap<number, readonly IrValueId[]> } {
  const { written, inArms, entering, reads } = slotsOfTurn(turn);
  /** The first of the reads says the type of a slot. Without one nothing asks for what is written there. */
  const byType = (slots: ReadonlySet<number>, readsOfSlot: (slot: number) => readonly IrValueId[]) => {
    const known = new Map<number, IrType>();
    for (const slot of slots) {
      const [read] = readsOfSlot(slot);
      if (read !== undefined) known.set(slot, types.get(read)!);
    }
    return known;
  };
  const readBehind = (slot: number) => readsOf(slot).filter((read) => !reads.has(read));
  const kept = byType(written, (slot) => entering.get(slot) ?? readBehind(slot));
  return { entering, kept, inArms: byType(inArms, readsOf) };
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
