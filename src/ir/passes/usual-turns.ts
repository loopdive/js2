// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9479) Puts a copy of a loop in front of it that only makes turns of the usual kind:
 *
 *     done: {
 *       copy: {
 *         if (c, i or j is no int32) break copy; if (!condition) break copy; what is the same in each turn;
 *         turns: for (;;) {
 *           if (!condition) { what the condition wrote; break done; }
 *           if (!(i in a)) break turns; …; b[j] = …; c, i, j = the next ones
 *         }
 *       }
 *       the loop as it was
 *     }
 *
 * `analysis/usual-turns.ts` finds the loops. A test that fails leaves the copy with the slots that the turn began with, as
 * the copy writes them at the end of a turn only. So the loop behind it makes that turn, whatever it is, and all that
 * follow. It makes the last test of the condition too, unless the copy `finishes` and goes past it. (#11117) A `return` or
 * `break` is part of the copy, if no store of the turn still waits behind it.
 *
 * The pass runs in front of `narrowIntegers`, which finds the ranges that the tests leave.
 */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { effectsOf } from "../analysis/effects.js";
import {
  addSlotLike,
  CopyBudget,
  LabelRanges,
  labelsSetIn,
  LoopCopy,
  OwnSlots,
  SecondCopy,
  type CopyLabels,
} from "../analysis/loop-copies.js";
import { instructionsOf } from "../analysis/loop-constants.js";
import { isIrLoop, type IrLoop } from "../analysis/slot-ssa.js";
import { hasRareArm, rareArm, usualArm, type IrBranch } from "../analysis/usual-arms.js";
import { usualTurnsIn, type UsualTurns } from "../analysis/usual-turns.js";
import {
  asLabelId,
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrSlotRead,
  type IrInstrVecGet,
  type IrLabelId,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { labelOf } from "../core/labels.js";
import { NOTHING, labeledBlock, leave, readSlot, statementIf, writeSlot } from "../core/statements.js";
import { BufferWriter } from "../packed/buffer-writer.js";
import { addAround, changeFunction, rewriteInstructions } from "../packed/edits.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { onPacked } from "../packed/reading.js";
import { type NewValues, PackedNewValues } from "./new-values.js";

export function separateUsualTurns(fn: IrFunction, dividesLoops = false, allocations?: AllocSiteRegistry): IrFunction {
  const turnsOf = usualTurnsIn(fn, dividesLoops);
  if (!turnsOf) return fn;
  const slots = [...(fn.slots ?? [])];
  const labels = new LabelRanges(fn);
  const budget = new CopyBudget();
  return onPacked(fn, (packed) => {
    const added = new PackedNewValues(packed);
    const copies = new Map<IrInstr, TurnCopy>();
    const isCopied = (loop: IrLoop): boolean => {
      const turns = turnsOf(loop);
      if (!turns || !budget.take(turns.size)) return false;
      copies.set(loop, new TurnCopy(turns, added, slots, labels.next(), allocations));
      return true;
    };
    /** Outer loops first: what is inside of one that has a copy stays as it is. */
    const visit = (buffer: readonly IrInstr[]): void => {
      for (const instr of buffer) if (!isIrLoop(instr) || !isCopied(instr)) forEachNestedBuffer(instr, visit);
    };
    for (const { instrs } of fn.blocks) visit(instrs);
    if (copies.size === 0) return false;
    rewriteInstructions(packed, (row, out) => {
      const copy = copies.get(packed.sources[row]!);
      if (copy) copy.addWithLoop(packed, row, out);
      else out.add(row);
    });
    changeFunction(packed, { slots });
    return true;
  });
}

/** A part of the copy that is being made. */
interface Place {
  readonly instrs: IrInstr[];
  /** Where a test goes that fails there. */
  readonly wayOut: IrLabelId;
}

class TurnCopy extends LoopCopy {
  /** The slots of the copy for the ones that the loop keeps something in. */
  private readonly own: OwnSlots;
  /** What the turn has written to a slot up to this point. */
  private readonly held = new Map<number, IrValueId>();
  /** While the copy makes a branch, the slots that hold what its arms write. */
  private readonly armSlots = new Map<number, number>();
  /** What stands in front of the first turn. A test that fails there leaves past what is written back. */
  private readonly inFront: Place = { instrs: [], wayOut: this.labels.skip };
  /** What the turn does behind its last test. */
  private readonly behindTests: Place = { instrs: [], wayOut: this.labels.exit };
  /** The labels that the loop sets. A way out has them moved up by `labels.offset`, and every other label as it is. */
  private readonly ownLabels: ReadonlySet<IrLabelId>;
  /** What is behind the loop: the loop's own label as a way out has it, so that its `break` goes there. */
  private readonly past: IrLabelId;
  /** Where the instruction stands whose parts are being copied. */
  private outer = this.inFront;

  constructor(
    private readonly turns: UsualTurns,
    private readonly added: NewValues,
    private readonly slots: IrSlotDef[],
    labels: CopyLabels,
    private readonly allocations: AllocSiteRegistry | undefined,
  ) {
    super(labels, () => added.next());
    this.ownLabels = labelsSetIn(instructionsOf(turns.loop));
    const own = labelOf(turns.loop);
    this.past = own === undefined ? labels.done : asLabelId(own + labels.offset);
    this.own = new OwnSlots(slots, "turn", this.fresh, turns.loop);
  }

  /** Adds the copy to `out`, and the loop behind it, which stands at `row`. */
  addWithLoop(packed: PackedFunction, row: number, out: BufferWriter): void {
    const { site } = this.turns.loop;
    const both = this.turns.finishes ? new BufferWriter(packed) : out;
    both.push(this.block());
    both.add(row);
    if (both !== out) out.add(addAround(packed, { ...labeledBlock(this.past, []), site }, both.first));
  }

  /** The copy behind the tests in front of it. Behind one that fails nothing has changed, so nothing is written back. */
  private block(): IrInstr {
    const { added, inFront, labels, own, turns } = this;
    const before = inFront.instrs;
    const { loop } = turns;
    const { site } = loop;
    for (const [slotIndex, type] of turns.kept) {
      own.add(slotIndex, type, true);
      const first = added.next();
      before.push({ ...readSlot(slotIndex, first, type), site });
      const integer = this.firstInteger(slotIndex, first, before);
      // `==` is not enough: a copy that begins with 0 for `-0` is wrong.
      if (integer !== undefined)
        this.leaveUnless(added.haveSameBits(integer, first, loop, before), true, loop, inFront);
      before.push({ ...writeSlot(own.of(slotIndex), integer ?? first), site });
    }
    const always: IrInstr[] = [];
    const condValue = added.constantWord(1, loop, always);
    for (const factor of turns.factors.entering) this.asInteger(factor);
    const body = this.turn();
    const copy: IrInstr = { kind: "while.loop", cond: always, condValue, body, ...NOTHING, site };
    const untilExit = { ...labeledBlock(labels.exit, [copy]), site };
    if (!turns.finishes) return { ...labeledBlock(labels.skip, [...before, untilExit, ...own.handedBack()]), site };
    const givenUp = [untilExit, ...own.handedBack(), { ...leave(labels.skip), site }];
    const untilEnd = { ...labeledBlock(labels.end, givenUp), site };
    const past = { ...leave(this.past), site };
    return { ...labeledBlock(labels.skip, [...before, untilEnd, ...own.handedBack(), past]), site };
  }

  /** The integer that the first turn begins with, if `number` in the slot is one. */
  private firstInteger(slotIndex: number, number: IrValueId, out: IrInstr[]): IrValueId | undefined {
    const { added, turns } = this;
    const { loop } = turns;
    if (turns.carries.has(slotIndex)) return this.integerOf(number, loop, out);
    if (!turns.keys.has(slotIndex)) return undefined;
    // `number << 1 >> 1` leaves room for the step to the next element.
    const one = added.constantNumber(1, loop, out);
    const twice = added.number({ kind: "binary", op: "js.shl", lhs: number, rhs: one }, loop, out);
    return added.number({ kind: "binary", op: "js.shr_s", lhs: twice, rhs: one }, loop, out);
  }

  private integerOf(number: IrValueId, user: IrInstr, out: IrInstr[]): IrValueId {
    const word = this.added.word({ kind: "unary", op: "i32.trunc_sat_f64_s", rand: number }, user, out);
    return this.added.number({ kind: "unary", op: "f64.convert_i32_s", rand: word }, user, out);
  }

  /**
   * One turn: its slots are written at the end, where no test can fail any more. The steady steps of the condition stand
   * in front of the copy after both questions, and a later pass takes the second ones away.
   */
  private turn(): IrInstr[] {
    const { behindTests, held, inFront, labels, turns } = this;
    const { loop } = turns;
    this.copy(loop.cond, inFront);
    this.leaveUnless(this.valueOf(loop.condValue), true, loop, inFront);
    held.clear();
    behindTests.instrs.length = 0;
    const turn: Place = { instrs: [], wayOut: labels.exit };
    this.copy(loop.cond, turn);
    const goesOn = this.valueOf(loop.condValue);
    const { site } = loop;
    if (turns.finishes)
      turn.instrs.push({ ...statementIf(goesOn, [], [...this.heldWrites(), { ...leave(labels.end), site }]), site });
    else this.leaveUnless(goesOn, true, loop, turn);
    this.copy(turns.body, turn);
    return [...turn.instrs, ...behindTests.instrs, ...this.heldWrites()];
  }

  /** Writes to the slots of the copy what the turn has written up to here. */
  private heldWrites(): IrInstr[] {
    const { held, own, turns } = this;
    const { site } = turns.loop;
    return [...turns.kept.keys()].flatMap((slot) => {
      const value = held.get(slot);
      return value === undefined ? [] : [{ ...writeSlot(own.of(slot), value), site }];
    });
  }

  private copy(buffer: readonly IrInstr[], place: Place): void {
    for (const instr of buffer) {
      if (hasRareArm(instr))
        this.copyUsualArm(instr, this.placeOf(instr, place), place, (instrs) => this.copy(instrs, place));
      else if (instr.kind === "slot.write") this.held.set(instr.slotIndex, this.valueOf(instr.value));
      else {
        if (instr.kind === "vec.get" && this.turns.steady.has(instr)) this.askForElement(instr);
        this.copyWithArms(instr, this.placeOf(instr, place));
      }
      if (instr.result !== null && this.turns.factors.steady.has(instr.result)) this.asInteger(instr.result);
    }
  }

  /** Leaves unless `factor`, which is the same in each turn, is an int32. The turns read it as one. */
  private asInteger(factor: IrValueId): void {
    const { added, inFront } = this;
    const { loop } = this.turns;
    const number = this.valueOf(factor);
    const integer = this.integerOf(number, loop, inFront.instrs);
    this.leaveUnless(added.haveSameBits(integer, number, loop, inFront.instrs), true, loop, inFront);
    this.values.set(factor, integer);
  }

  /** (#11006) Leaves in front of the first turn unless the array has the element, which the turns read once. */
  private askForElement(read: IrInstrVecGet): void {
    const { added, inFront } = this;
    const length = added.word({ kind: "vec.len", vec: this.valueOf(read.vec), integer: true }, read, inFront.instrs);
    const isElement = { kind: "binary", op: "i32.lt_u", lhs: this.valueOf(read.index), rhs: length } as const;
    this.leaveUnless(added.word(isElement, read, inFront.instrs), true, read, inFront);
  }

  /** What an arm writes to a slot is held for the rest of the turn too, so it goes through a slot of its own. */
  private copyWithArms(instr: IrInstr, place: Place): void {
    const { site } = instr;
    const { instrs: out } = place;
    const { writeSlots } = effectsOf(instr);
    this.outer = place;
    for (const [slot, type] of this.turns.inArms) {
      if (!writeSlots.has(slot)) continue;
      const armSlot = addSlotLike(this.slots, slot, "arm");
      const before = this.held.get(slot) ?? this.added.next();
      if (!this.held.has(slot)) out.push({ ...readSlot(this.own.of(slot), before, type), site });
      out.push({ ...writeSlot(armSlot, before), site });
      this.armSlots.set(slot, armSlot);
    }
    out.push(...this.copied(instr));
    for (const [slot, armSlot] of this.armSlots) {
      const after = this.added.next();
      out.push({ ...readSlot(armSlot, after, this.turns.inArms.get(slot)!), site });
      this.held.set(slot, after);
    }
    this.armSlots.clear();
  }

  /** Where the copy makes `instr`, which is otherwise at the end of `place`. */
  private placeOf(instr: IrInstr, place: Place): Place {
    if (this.turns.steady.has(instr)) return this.inFront;
    return this.turns.behindTests.has(instr) ? this.behindTests : place;
  }

  protected copied(instr: IrInstr): IrInstr[] {
    if (hasRareArm(instr)) {
      const arm: Place = { ...this.outer, instrs: [] };
      const copyArm = (instrs: readonly IrInstr[]) => arm.instrs.push(...instrs.flatMap((part) => this.copied(part)));
      this.copyUsualArm(instr, arm, arm, copyArm);
      return arm.instrs;
    }
    if (instr.kind === "slot.read") return this.slotRead(instr);
    if (instr.kind !== "slot.write") return [this.renamed(instr)];
    // Without a slot for it nothing reads what the arm writes.
    const slotIndex = this.armSlots.get(instr.slotIndex);
    return slotIndex === undefined ? [] : [{ ...writeSlot(slotIndex, this.valueOf(instr.value)), site: instr.site }];
  }

  /** A slot that the turn has not written is read where the loop reads it, because each test in front says more about it. */
  private slotRead(read: IrInstrSlotRead): IrInstr[] {
    const { slotIndex, result } = read;
    const armSlot = this.armSlots.get(slotIndex);
    if (armSlot !== undefined) return [{ ...read, slotIndex: armSlot, result: this.define(read) }];
    const held = this.held.get(slotIndex);
    if (held === undefined) return [{ ...read, slotIndex: this.own.of(slotIndex), result: this.define(read) }];
    this.values.set(result!, held);
    return [];
  }

  /** The usual arm behind its test, which stands at `testPlace`, and the answer of the branch at `place`. */
  private copyUsualArm(
    branch: IrBranch,
    testPlace: Place,
    place: Place,
    copyArm: (instrs: readonly IrInstr[]) => void,
  ): void {
    const { holds, instrs, value } = usualArm(branch);
    const wayOut = testPlace.wayOut === this.labels.exit ? this.wayOutOf(rareArm(branch)) : undefined;
    this.leaveUnless(this.valueOf(branch.cond), holds, branch, testPlace, wayOut);
    copyArm(instrs);
    if (value === undefined) return;
    const answer = this.valueOf(value);
    this.values.set(branch.result!, this.turns.testsAnswer(branch) ? this.wordOrLeave(answer, branch, place) : answer);
  }

  /** `number` as an int32. It may be `-0`, which has the same low bits, and so has all that is computed from it. */
  private wordOrLeave(number: IrValueId, user: IrInstr, place: Place): IrValueId {
    const integer = this.integerOf(number, user, place.instrs);
    const isInt32 = this.added.word({ kind: "binary", op: "f64.eq", lhs: integer, rhs: number }, user, place.instrs);
    this.leaveUnless(isInt32, true, user, place);
    return integer;
  }

  /** The `arm` by which the turn leaves the loop, where it can. It reads the slots of the loop, as does the code it goes to. */
  private wayOutOf(arm: readonly IrInstr[]): IrInstr[] | undefined {
    const { labels, turns } = this;
    if (!turns.exits.has(arm)) return undefined;
    const copy = new SecondCopy(labels, this.fresh, this.ownLabels, this.allocations, this.values);
    const written = [...this.held].map(([slot, value]) => ({ ...writeSlot(slot, value), site: turns.loop.site }));
    return [...this.own.handedBack(), ...written, ...arm.flatMap((instr) => copy.of(instr))];
  }

  private leaveUnless(
    cond: IrValueId,
    holds: boolean,
    { site }: IrInstr,
    { instrs, wayOut }: Place,
    exit: IrInstr[] = [{ ...leave(wayOut), site }],
  ): void {
    instrs.push({ ...(holds ? statementIf(cond, [], exit) : statementIf(cond, exit)), site });
  }
}
