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
 * follow. It makes the last test of the condition too, unless the copy `finishes` and goes past it.
 *
 * The pass runs in front of `narrowIntegers`, which finds the ranges that the tests leave.
 */
import { OwnSlots, type CopyLabels } from "../analysis/loop-copies.js";
import type { IrBranch } from "../analysis/usual-arms.js";
import type { UsualTurns } from "../analysis/usual-turns.js";
import type { IrInstr, IrSlotDef, IrValueId } from "../core/nodes.js";
import { NOTHING, labeledBlock, leave, readSlot, statementIf, writeSlot } from "../core/statements.js";
import { BufferWriter } from "../packed/buffer-writer.js";
import { addAround } from "../packed/edits.js";
import type { PackedFunction } from "../packed/packed-function.js";
import type { NewValues } from "./new-values.js";
import { type Place, UsualCopy } from "./usual-copy.js";

export class TurnCopy extends UsualCopy<UsualTurns> {
  /** The slots of the copy for the ones that the loop keeps something in. */
  private readonly own: OwnSlots;
  /** What stands in front of the first turn. A test that fails there leaves past what is written back. */
  private readonly inFront: Place = { instrs: [], wayOut: this.labels.skip, found: new Map() };

  constructor(turns: UsualTurns, added: NewValues, slots: IrSlotDef[], labels: CopyLabels) {
    super(turns, added, slots, labels);
    this.own = new OwnSlots(slots, "turn", this.fresh, turns.loop);
  }

  /** Adds the copy to `out`, and the loop behind it. */
  addWith(packed: PackedFunction, { first }: BufferWriter, out: BufferWriter): void {
    const { site } = this.work.loop;
    const both = this.work.finishes ? new BufferWriter(packed) : out;
    both.push(this.block());
    both.add(first);
    if (both !== out) out.add(addAround(packed, { ...labeledBlock(this.labels.done, []), site }, both.first));
  }

  /** The copy behind the tests in front of it. Behind one that fails nothing has changed, so nothing is written back. */
  private block(): IrInstr {
    const { added, inFront, labels, own, work: turns } = this;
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
    const past = { ...leave(labels.done), site };
    return { ...labeledBlock(labels.skip, [...before, untilEnd, ...own.handedBack(), past]), site };
  }

  /** The integer that the first turn begins with, if `number` in the slot is one. */
  private firstInteger(slotIndex: number, number: IrValueId, out: IrInstr[]): IrValueId | undefined {
    const { added, work: turns } = this;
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
    const { behindTests, held, inFront, labels, work: turns } = this;
    const { loop } = turns;
    this.copy(loop.cond, inFront);
    this.leaveUnless(this.valueOf(loop.condValue), true, loop, inFront);
    held.clear();
    behindTests.instrs.length = 0;
    // A test of the turn says nothing about what stands in front of the loop.
    const turn: Place = { instrs: [], wayOut: labels.exit, found: new Map(inFront.found) };
    this.copy(loop.cond, turn);
    const goesOn = this.valueOf(loop.condValue);
    const { site } = loop;
    if (turns.finishes)
      turn.instrs.push({
        ...statementIf(goesOn, [], [...this.heldWrites(loop.site), { ...leave(labels.end), site }]),
        site,
      });
    else this.leaveUnless(goesOn, true, loop, turn);
    this.copy(turns.body, turn);
    return [...turn.instrs, ...behindTests.instrs, ...this.heldWrites(loop.site)];
  }

  protected override slotFor(slot: number): number {
    return this.own.of(slot);
  }

  protected override placeOf(instr: IrInstr, place: Place): Place {
    return this.work.steady.has(instr) ? this.inFront : super.placeOf(instr, place);
  }

  protected override copy(buffer: readonly IrInstr[], place: Place): void {
    for (const instr of buffer) {
      super.copy([instr], place);
      if (instr.result !== null && this.work.factors.steady.has(instr.result)) this.asInteger(instr.result);
    }
  }

  /** (#10111) An answer of which only the low bits count is taken as an int32. */
  protected override answerOf(branch: IrBranch, answer: IrValueId, place: Place): IrValueId {
    return this.work.testsAnswer(branch) ? this.wordOrLeave(answer, branch, place) : answer;
  }

  /** Leaves unless `factor`, which is the same in each turn, is an int32. The turns read it as one. */
  private asInteger(factor: IrValueId): void {
    const { added, inFront } = this;
    const { loop } = this.work;
    const number = this.valueOf(factor);
    const integer = this.integerOf(number, loop, inFront.instrs);
    this.leaveUnless(added.haveSameBits(integer, number, loop, inFront.instrs), true, loop, inFront);
    this.values.set(factor, integer);
  }

  /** `number` as an int32. It may be `-0`, which has the same low bits, and so has all that is computed from it. */
  private wordOrLeave(number: IrValueId, user: IrInstr, place: Place): IrValueId {
    const integer = this.integerOf(number, user, place.instrs);
    const isInt32 = this.added.word({ kind: "binary", op: "f64.eq", lhs: integer, rhs: number }, user, place.instrs);
    this.leaveUnless(isInt32, true, user, place);
    return integer;
  }
}
