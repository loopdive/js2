// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9479) Puts a copy of a loop in front of it that only makes turns of the usual kind:
 *
 *     if (c, i and j are int32) {
 *       turns: for (;;) { if (!condition) break turns; if (!(i in a)) break turns; …; b[j] = …; c, i, j = the next ones }
 *     }
 *     the loop as it was
 *
 * `analysis/usual-turns.ts` finds the loops. A test that fails leaves the copy with the slots that the turn began with, as
 * the copy writes them at the end of a turn only. So the loop behind it makes that turn, whatever it is, and all that
 * follow. It makes the last test of the condition too, which may write slots.
 *
 * The pass runs in front of `narrowIntegers`, which finds the ranges that the tests leave.
 */
import { CopyBudget, LabelRanges, LoopCopy, type CopyLabels } from "../analysis/loop-copies.js";
import { isIrLoop, type IrLoop } from "../analysis/slot-ssa.js";
import { hasRareArm, usualArm, usualTurnsIn, type UsualTurns } from "../analysis/usual-turns.js";
import {
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrInstrIfStmt,
  type IrInstrSlotRead,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { NOTHING, labeledBlock, leave, readSlot, statementIf, writeSlot } from "../core/statements.js";
import { changeFunction, insertInFront } from "../packed/edits.js";
import { onPacked } from "../packed/reading.js";
import { type NewValues, PackedNewValues } from "./new-values.js";

export function separateUsualTurns(fn: IrFunction): IrFunction {
  const turnsOf = usualTurnsIn(fn);
  if (!turnsOf) return fn;
  const slots = [...(fn.slots ?? [])];
  const labels = new LabelRanges(fn);
  const budget = new CopyBudget();
  return onPacked(fn, (packed) => {
    const added = new PackedNewValues(packed);
    const copies = new Map<IrInstr, readonly IrInstr[]>();
    const isCopied = (loop: IrLoop): boolean => {
      const turns = budget.allows(loop) ? turnsOf(loop) : undefined;
      if (!turns) return false;
      budget.spend(loop);
      copies.set(loop, new TurnCopy(turns, loop, added, slots, labels.next()).instrs());
      return true;
    };
    /** Outer loops first: what is inside of one that has a copy stays as it is. */
    const visit = (buffer: readonly IrInstr[]): void => {
      for (const instr of buffer) if (!isIrLoop(instr) || !isCopied(instr)) forEachNestedBuffer(instr, visit);
    };
    for (const { instrs } of fn.blocks) visit(instrs);
    if (copies.size === 0) return false;
    insertInFront(packed, copies);
    changeFunction(packed, { slots });
    return true;
  });
}

class TurnCopy extends LoopCopy {
  /** The slot of the copy for each one that the loop keeps something in. */
  private readonly ownSlots = new Map<number, number>();
  /** What the turn has written to a slot up to this point. */
  private readonly held = new Map<number, IrValueId>();

  constructor(
    private readonly turns: UsualTurns,
    private readonly loop: IrLoop,
    private readonly added: NewValues,
    private readonly slots: IrSlotDef[],
    labels: CopyLabels,
  ) {
    super(labels, () => added.next());
  }

  /** The tests in front of the copy, and the copy behind them. */
  instrs(): IrInstr[] {
    const { added, loop, turns } = this;
    const { site } = loop;
    const out: IrInstr[] = [];
    const begins: IrInstr[] = [];
    const ends: IrInstr[] = [];
    const tests: IrValueId[] = [];
    for (const [slotIndex, type] of turns.kept) {
      const ownSlot = this.slots.length;
      this.slots.push({ ...this.slots[slotIndex]!, index: ownSlot, name: `${this.slots[slotIndex]!.name}#turn` });
      this.ownSlots.set(slotIndex, ownSlot);
      const [value, last] = [added.next(), added.next()];
      out.push({ ...readSlot(slotIndex, value, type), site });
      const own = turns.integers.has(slotIndex) ? this.testedInteger(value, tests, out) : value;
      begins.push({ ...writeSlot(ownSlot, own), site });
      ends.push({ ...readSlot(ownSlot, last, type), site }, { ...writeSlot(slotIndex, last), site });
    }
    const cond = tests.reduce((lhs, rhs) => added.word({ kind: "binary", op: "i32.and", lhs, rhs }, loop, out));
    const always: IrInstr[] = [];
    const condValue = added.constantWord(1, loop, always);
    const body = this.turn();
    const copy: IrInstr = { kind: "while.loop", cond: always, condValue, body, ...NOTHING, site };
    const block = { ...labeledBlock(this.labels.exit, [copy]), site };
    out.push({ ...statementIf(cond, [...begins, block, ...ends]), site });
    return out;
  }

  /** `number` as the int32 that it is where the test holds, bit by bit: `-0` is none. */
  private testedInteger(number: IrValueId, tests: IrValueId[], out: IrInstr[]): IrValueId {
    const { added, loop } = this;
    const integer = this.integerOf(number, loop, out);
    const [lhs, rhs] = [integer, number].map((rand) =>
      added.wide({ kind: "unary", op: "i64.reinterpret_f64", rand }, loop, out),
    );
    tests.push(added.word({ kind: "binary", op: "i64.eq", lhs: lhs!, rhs: rhs! }, loop, out));
    return integer;
  }

  private integerOf(number: IrValueId, user: IrInstr, out: IrInstr[]): IrValueId {
    const word = this.added.word({ kind: "unary", op: "i32.trunc_sat_f64_s", rand: number }, user, out);
    return this.added.number({ kind: "unary", op: "f64.convert_i32_s", rand: word }, user, out);
  }

  /** One turn: its slots are written at the end, where no test can fail any more. */
  private turn(): IrInstr[] {
    const out: IrInstr[] = [];
    this.copy(this.loop.cond, out);
    this.leaveUnless(this.valueOf(this.loop.condValue), true, this.loop, out);
    this.copy(this.turns.body, out);
    for (const [slot, slotIndex] of this.ownSlots) {
      const value = this.held.get(slot);
      if (value !== undefined) out.push({ ...writeSlot(slotIndex, value), site: this.loop.site });
    }
    return out;
  }

  private copy(buffer: readonly IrInstr[], out: IrInstr[]): void {
    for (const instr of buffer) {
      if (hasRareArm(instr)) this.copyUsualArm(instr, out);
      else if (instr.kind === "slot.write") this.held.set(instr.slotIndex, this.valueOf(instr.value));
      else out.push(...this.copied(instr));
    }
  }

  /** What is inside of another instruction only reads. */
  protected copied(instr: IrInstr): IrInstr[] {
    return instr.kind === "slot.read" ? this.slotRead(instr) : [this.renamed(instr)];
  }

  /** A slot that the turn has not written is read where the loop reads it, because each test in front says more about it. */
  private slotRead(read: IrInstrSlotRead): IrInstr[] {
    const { slotIndex, result } = read;
    const held = this.held.get(slotIndex);
    if (held === undefined)
      return [{ ...read, slotIndex: this.ownSlots.get(slotIndex) ?? slotIndex, result: this.define(read) }];
    this.values.set(result!, held);
    return [];
  }

  private copyUsualArm(branch: IrInstrIf | IrInstrIfStmt, out: IrInstr[]): void {
    const { holds, instrs, value } = usualArm(branch);
    this.leaveUnless(this.valueOf(branch.cond), holds, branch, out);
    this.copy(instrs, out);
    if (value === undefined) return;
    const answer = this.valueOf(value);
    this.values.set(branch.result!, this.turns.testsAnswer(branch) ? this.wordOrLeave(answer, branch, out) : answer);
  }

  /** `number` as an int32. It may be `-0`, which has the same low bits, and so has all that is computed from it. */
  private wordOrLeave(number: IrValueId, user: IrInstr, out: IrInstr[]): IrValueId {
    const integer = this.integerOf(number, user, out);
    const isInt32 = this.added.word({ kind: "binary", op: "f64.eq", lhs: integer, rhs: number }, user, out);
    this.leaveUnless(isInt32, true, user, out);
    return integer;
  }

  private leaveUnless(cond: IrValueId, holds: boolean, { site }: IrInstr, out: IrInstr[]): void {
    const exit = [{ ...leave(this.labels.exit), site }];
    out.push({ ...(holds ? statementIf(cond, [], exit) : statementIf(cond, exit)), site });
  }
}
