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
import { firstFreeLabel, sizeOf } from "../analysis/loop-copies.js";
import { isIrLoop, type IrLoop } from "../analysis/slot-ssa.js";
import { hasRareArm, usualArm, usualTurnsIn, type UsualTurns } from "../analysis/usual-turns.js";
import { mapDirectUses } from "../core/instruction-fields.js";
import {
  asLabelId,
  flatMapArray,
  mapNestedBuffers,
  mapArray,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrInstrIfStmt,
  type IrInstrSlotRead,
  type IrLabelId,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { asVal } from "../core/types.js";
import { NewValues } from "./new-values.js";

/** Instructions that a loop may have to be copied. */
const MAX_COPIED = 400;
const NOTHING = { result: null, resultType: null } as const;

export function separateUsualTurns(fn: IrFunction): IrFunction {
  const turnsOf = usualTurnsIn(fn);
  if (!turnsOf) return fn;
  const added = new NewValues(fn.valueCount);
  const slots = [...(fn.slots ?? [])];
  let label = firstFreeLabel(fn);
  const rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      const turns = isIrLoop(instr) && sizeOf(instr) <= MAX_COPIED ? turnsOf(instr) : undefined;
      if (!turns) return mapNestedBuffers(instr, rewrite);
      const [loopLabel, exit] = [asLabelId(label++), asLabelId(label++)];
      return [...new TurnCopy(turns, instr as IrLoop, added, slots, exit).instrs(loopLabel), instr];
    });
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = rewrite(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks, slots, valueCount: added.valueCount };
}

class TurnCopy {
  /** What each value of the loop is called in the copy. */
  private readonly values = new Map<IrValueId, IrValueId>();
  /** The slot of the copy for each one that the loop keeps something in. */
  private readonly ownSlots = new Map<number, number>();
  /** What the turn has written to a slot up to this point. */
  private readonly held = new Map<number, IrValueId>();

  constructor(
    private readonly turns: UsualTurns,
    private readonly loop: IrLoop,
    private readonly added: NewValues,
    private readonly slots: IrSlotDef[],
    private readonly exit: IrLabelId,
  ) {}

  /** The tests in front of the copy, and the copy behind them. */
  instrs(loopLabel: IrLabelId): IrInstr[] {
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
      out.push({ kind: "slot.read", slotIndex, result: value, resultType: type, site });
      const own = turns.integers.has(slotIndex) ? this.testedInteger(value, tests, out) : value;
      begins.push({ kind: "slot.write", slotIndex: ownSlot, value: own, ...NOTHING, site });
      ends.push({ kind: "slot.read", slotIndex: ownSlot, result: last, resultType: type, site });
      ends.push({ kind: "slot.write", slotIndex, value: last, ...NOTHING, site });
    }
    const cond = tests.reduce((lhs, rhs) => added.word({ kind: "binary", op: "i32.and", lhs, rhs }, loop, out));
    const always: IrInstr[] = [];
    const condValue = added.constantWord(1, loop, always);
    const body = this.turn();
    const copy: IrInstr = { kind: "while.loop", cond: always, condValue, body, loopLabel, ...NOTHING, site };
    const block: IrInstr = { kind: "labeled.block", label: this.exit, body: [copy], ...NOTHING, site };
    out.push({ kind: "if.stmt", cond, then: [...begins, block, ...ends], else: [], ...NOTHING, site });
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
    const { condition, body } = this.turns;
    const out: IrInstr[] = [];
    this.copy(condition, out);
    this.leaveUnless(this.valueOf(this.loop.condValue), true, this.loop, out);
    this.copy(body, out);
    for (const [slot, slotIndex] of this.ownSlots) {
      const value = this.held.get(slot);
      if (value !== undefined) out.push({ kind: "slot.write", slotIndex, value, ...NOTHING, site: this.loop.site });
    }
    return out;
  }

  private copy(buffer: readonly IrInstr[], out: IrInstr[]): void {
    for (const instr of buffer) {
      if (hasRareArm(instr)) this.copyUsualArm(instr, out);
      else if (instr.kind === "slot.write") this.held.set(instr.slotIndex, this.valueOf(instr.value));
      else if (instr.kind === "slot.read") this.readSlot(instr, out);
      else out.push(this.renamed(instr, out));
    }
  }

  /** A slot that the turn has not written is read where the loop reads it, because each test in front says more about it. */
  private readSlot(read: IrInstrSlotRead, out: IrInstr[]): void {
    const { slotIndex, result } = read;
    const held = this.held.get(slotIndex) ?? this.added.next();
    this.values.set(result!, held);
    if (this.held.has(slotIndex)) return;
    out.push({ ...read, slotIndex: this.ownSlots.get(slotIndex) ?? slotIndex, result: held });
  }

  private copyUsualArm(branch: IrInstrIf | IrInstrIfStmt, out: IrInstr[]): void {
    const { holds, instrs, value } = usualArm(branch);
    this.leaveUnless(this.valueOf(branch.cond), holds, branch, out);
    this.copy(instrs, out);
    if (value === undefined) return;
    const answer = this.valueOf(value);
    const isWord = asVal(branch.resultType!)?.kind === "f64" && this.turns.endsInWord(branch.result!);
    this.values.set(branch.result!, isWord ? this.wordOrLeave(answer, branch, out) : answer);
  }

  /** `number` as an int32. It may be `-0`, which has the same low bits, and so has all that is computed from it. */
  private wordOrLeave(number: IrValueId, user: IrInstr, out: IrInstr[]): IrValueId {
    const integer = this.integerOf(number, user, out);
    const isInt32 = this.added.word({ kind: "binary", op: "f64.eq", lhs: integer, rhs: number }, user, out);
    this.leaveUnless(isInt32, true, user, out);
    return integer;
  }

  private leaveUnless(cond: IrValueId, holds: boolean, { site }: IrInstr, out: IrInstr[]): void {
    const leave: IrInstr = { kind: "br.label", label: this.exit, mode: "break", ...NOTHING, site };
    const [then, otherwise] = holds ? [[], [leave]] : [[leave], []];
    out.push({ kind: "if.stmt", cond, then, else: otherwise, ...NOTHING, site });
  }

  /** `instr` on the values of the copy. What is inside of it only reads. */
  private renamed(instr: IrInstr, out: IrInstr[]): IrInstr {
    const inside = mapNestedBuffers(instr, (buffer) =>
      buffer.flatMap((nested) => {
        if (nested.kind !== "slot.read") return [this.renamed(nested, out)];
        this.readSlot(nested, out);
        return [];
      }),
    );
    const renamed = mapDirectUses(inside, (value) => this.valueOf(value));
    if (instr.result === null) return renamed;
    const result = this.added.next();
    this.values.set(instr.result, result);
    return { ...renamed, result };
  }

  private valueOf(value: IrValueId): IrValueId {
    return this.values.get(value) ?? value;
  }
}
