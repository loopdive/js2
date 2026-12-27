// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9479) Puts a copy of a loop in front of it that only makes turns of the usual kind:
 *
 *     copy: {
 *       if (c, i or j is no int32) break copy; if (!condition) break copy; what is the same in each turn;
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
import { hasRareArm, usualArm, type IrBranch } from "../analysis/usual-arms.js";
import { usualTurnsIn, type UsualTurns } from "../analysis/usual-turns.js";
import {
  forEachInstrDeep,
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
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
      const turns = turnsOf(loop);
      if (!turns || !budget.allows(turns.size)) return false;
      budget.spend(turns.size);
      copies.set(loop, [new TurnCopy(turns, loop, added, slots, labels.next()).block()]);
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
  /** While the copy makes a branch, the slots that hold what its arms write. */
  private readonly armSlots = new Map<number, number>();
  /** What stands in front of the first turn. */
  private readonly inFront: IrInstr[] = [];
  /** Where a test in an arm goes that fails: past the copy, while it asks the condition in front of the first turn. */
  private wayOut = this.labels.skip;
  /** What the turn does behind its last test. */
  private readonly behindTests: IrInstr[] = [];

  constructor(
    private readonly turns: UsualTurns,
    private readonly loop: IrLoop,
    private readonly added: NewValues,
    private readonly slots: IrSlotDef[],
    labels: CopyLabels,
  ) {
    super(labels, () => added.next());
  }

  /** The copy behind the tests in front of it. Behind one that fails nothing has changed, so nothing is written back. */
  block(): IrInstr {
    const { added, inFront, labels, loop, turns } = this;
    const { site } = loop;
    const ends: IrInstr[] = [];
    for (const [slotIndex, type] of turns.kept) {
      const ownSlot = this.newSlot(slotIndex, "turn");
      this.ownSlots.set(slotIndex, ownSlot);
      const [first, last] = [added.next(), added.next()];
      inFront.push({ ...readSlot(slotIndex, first, type), site });
      const integer = this.firstInteger(slotIndex, first, inFront);
      if (integer !== undefined) this.leaveUnless(this.haveSameBits(integer, first, inFront), true, loop, inFront);
      inFront.push({ ...writeSlot(ownSlot, integer ?? first), site });
      ends.push({ ...readSlot(ownSlot, last, type), site }, { ...writeSlot(slotIndex, last), site });
    }
    const always: IrInstr[] = [];
    const condValue = added.constantWord(1, loop, always);
    const body = this.turn();
    const copy: IrInstr = { kind: "while.loop", cond: always, condValue, body, ...NOTHING, site };
    const untilExit = { ...labeledBlock(labels.exit, [copy]), site };
    return { ...labeledBlock(labels.skip, [...inFront, untilExit, ...ends]), site };
  }

  private newSlot(like: number, use: "turn" | "arm"): number {
    const slot = this.slots[like]!;
    return this.slots.push({ ...slot, index: this.slots.length, name: `${slot.name}#${use}` }) - 1;
  }

  /** The integer that the first turn begins with, if `number` in the slot is one. */
  private firstInteger(slotIndex: number, number: IrValueId, out: IrInstr[]): IrValueId | undefined {
    const { added, loop, turns } = this;
    if (turns.carries.has(slotIndex)) return this.integerOf(number, loop, out);
    if (!turns.keys.has(slotIndex)) return undefined;
    // `number << 1 >> 1` leaves room for the step to the next element.
    const one = added.constantNumber(1, loop, out);
    const twice = added.number({ kind: "binary", op: "js.shl", lhs: number, rhs: one }, loop, out);
    return added.number({ kind: "binary", op: "js.shr_s", lhs: twice, rhs: one }, loop, out);
  }

  /** `-0` has other ones than 0. */
  private haveSameBits(lhs: IrValueId, rhs: IrValueId, out: IrInstr[]): IrValueId {
    const { added, loop } = this;
    const [left, right] = [lhs, rhs].map((rand) =>
      added.wide({ kind: "unary", op: "i64.reinterpret_f64", rand }, loop, out),
    );
    return added.word({ kind: "binary", op: "i64.eq", lhs: left!, rhs: right! }, loop, out);
  }

  private integerOf(number: IrValueId, user: IrInstr, out: IrInstr[]): IrValueId {
    const word = this.added.word({ kind: "unary", op: "i32.trunc_sat_f64_s", rand: number }, user, out);
    return this.added.number({ kind: "unary", op: "f64.convert_i32_s", rand: word }, user, out);
  }

  /** One turn: its slots are written at the end, where no test can fail any more. */
  private turn(): IrInstr[] {
    const out: IrInstr[] = [];
    this.askCondition(this.inFront);
    this.wayOut = this.labels.exit;
    this.held.clear();
    this.behindTests.length = 0;
    this.askCondition(out);
    this.copy(this.turns.body, out);
    out.push(...this.behindTests);
    for (const [slot, slotIndex] of this.ownSlots) {
      const value = this.held.get(slot);
      if (value !== undefined) out.push({ ...writeSlot(slotIndex, value), site: this.loop.site });
    }
    return out;
  }

  private askCondition(out: IrInstr[]): void {
    this.copy(this.loop.cond, out);
    this.leaveUnless(this.valueOf(this.loop.condValue), true, this.loop, out);
  }

  private copy(buffer: readonly IrInstr[], out: IrInstr[]): void {
    for (const instr of buffer) {
      if (hasRareArm(instr)) {
        this.copyUsualArm(instr, out, () => this.copy(usualArm(instr).instrs, out), this.placeOf(instr, out));
      } else if (instr.kind === "slot.write") this.held.set(instr.slotIndex, this.valueOf(instr.value));
      else this.copyWithArms(instr, this.placeOf(instr, out));
    }
  }

  /** What an arm writes to a slot is held for the rest of the turn too, so it goes through a slot of its own. */
  private copyWithArms(instr: IrInstr, out: IrInstr[]): void {
    const { site } = instr;
    for (const [slot, type] of this.turns.inArms) {
      if (!writesSlot(instr, slot)) continue;
      const armSlot = this.newSlot(slot, "arm");
      const before = this.held.get(slot) ?? this.added.next();
      if (!this.held.has(slot)) out.push({ ...readSlot(this.ownSlots.get(slot) ?? slot, before, type), site });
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

  /** Where the copy makes `instr`, which is otherwise at the end of `out`. */
  private placeOf(instr: IrInstr, out: IrInstr[]): IrInstr[] {
    if (this.turns.steady.has(instr)) return this.inFront;
    return this.turns.behindTests.has(instr) ? this.behindTests : out;
  }

  protected copied(instr: IrInstr): IrInstr[] {
    if (hasRareArm(instr)) {
      const out: IrInstr[] = [];
      this.copyUsualArm(instr, out, () => out.push(...usualArm(instr).instrs.flatMap((part) => this.copied(part))));
      return out;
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
    if (held === undefined)
      return [{ ...read, slotIndex: this.ownSlots.get(slotIndex) ?? slotIndex, result: this.define(read) }];
    this.values.set(result!, held);
    return [];
  }

  private copyUsualArm(branch: IrBranch, out: IrInstr[], copyArm: () => void, test = out): void {
    const { holds, value } = usualArm(branch);
    this.leaveUnless(this.valueOf(branch.cond), holds, branch, test);
    copyArm();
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
    const exit = [{ ...leave(out === this.inFront ? this.labels.skip : this.wayOut), site }];
    out.push({ ...(holds ? statementIf(cond, [], exit) : statementIf(cond, exit)), site });
  }
}

function writesSlot(root: IrInstr, slot: number): boolean {
  let writes = false;
  forEachInstrDeep(root, (instr) => (writes ||= instr.kind === "slot.write" && instr.slotIndex === slot));
  return writes;
}
