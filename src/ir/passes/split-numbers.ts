// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { numberBoxes, numberJoins, numberSlots, slotOf, THEN, type NumberJoin } from "../analysis/number-homes.js";
import {
  isNeedlessShortcut,
  NUMBER_TEST,
  NUMBER_UNBOX,
  testedAsNumbers,
  type NumberTests,
} from "../analysis/tested-numbers.js";
import type { IrFunction, IrInstr, IrInstrIntrinsic, IrSlotDef, IrType } from "../core/nodes.js";
import { I31_DIFFERENCE_MISS } from "../../shared/contracts/dynamic-operator-helpers.js";
import { BufferWriter, readInstruction } from "../packed/buffer-writer.js";
import { copyInstruction, renameOperands, replaceInstruction } from "../packed/edits.js";
import { Part } from "../packed/fixed-parts.js";
import { operation } from "../packed/operations.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { onPacked, readingOf } from "../packed/reading.js";
import { type Arm, BOOLEAN, CARRIER, F64, justValue, type Parts, PartsCode } from "./number-parts.js";

const SLOT_READ = operation("slot.read");
const SLOT_WRITE = operation("slot.write");

/** The slots beside that of a split variable, which holds what is no number. */
interface NumberSlots {
  readonly number: number;
  readonly isNumber: number;
}
/** What a function keeps apart. */
interface Homes {
  readonly boxes: ReadonlyMap<number, number>;
  readonly joins: ReadonlyMap<number, NumberJoin>;
  readonly slots: ReadonlySet<number>;
  readonly tests: NumberTests;
}

class NumberSplitter {
  readonly #parts = new Map<number, Parts>();
  readonly #numberSlots = new Map<number, NumberSlots>();
  /** The values that go by another name. */
  readonly #names = new Map<number, number>();
  /** The values whose number test the arms around the instruction passed. */
  readonly #numbers: number[] = [];
  readonly #slots: IrSlotDef[];
  readonly #code: PartsCode;

  constructor(
    private readonly packed: PackedFunction,
    private readonly homes: Homes,
  ) {
    this.#code = new PartsCode(packed);
    this.#slots = [...(packed.fn.slots ?? [])];
    for (const index of homes.slots) {
      const { name } = this.#slots[index]!;
      this.#numberSlots.set(index, {
        number: this.#addSlot(`${name}.number`, "f64"),
        isNumber: this.#addSlot(`${name}.isNumber`, "i32"),
      });
    }
  }

  #addSlot(name: string, kind: "f64" | "i32"): number {
    const index = this.#slots.length;
    this.#slots.push({ index, name, type: { kind } });
    return index;
  }

  /** Changes the function, which has something to keep apart. */
  run(): true {
    const { packed } = this;
    for (let block = 0; block < packed.blockCount; block++) {
      const out = this.#rewrite(packed.blockFirst[block]!);
      const start = packed.blockUses[block]!;
      const count = packed.blockUseCount[block]!;
      const boxed = this.#boxed(start, count, {}, out);
      renameOperands(packed, start, count, boxed);
      renameOperands(packed, start, count, this.#names);
      packed.blockFirst[block] = out.first;
    }
    if (this.#slots.length > 0) packed.fn = { ...packed.fn, slots: this.#slots };
    return true;
  }

  #nameOf(value: number): number {
    return this.#names.get(value) ?? value;
  }

  /** Emits the parts of the join `whole`, whose arms are rewritten. */
  #splitJoin({ side, number }: NumberJoin, whole: number, out: BufferWriter): void {
    const { packed } = this;
    const { resultType, site } = packed.sources[whole]!;
    const parts = { cond: packed.operandOf(whole, 0), side };
    const armOf = (place: number): Arm => ({
      first: packed.bufferOf(whole, place),
      value: packed.operandOf(whole, 1 + place),
    });
    const numeric = armOf(side);
    const other = armOf(1 - side);
    const rest = packed.newValue();
    const none = this.#code.constant({ kind: "null", ty: resultType! }, resultType!, { site });
    let raw = this.#nameOf(number);
    // An arm that only makes the box has its number from outside.
    if (this.#makesMoreThan(numeric)) {
      const zero = this.#code.constant({ kind: "f64", value: 0 }, F64, { site });
      const chosen = packed.newValue();
      out.add(
        this.#code.choose(parts, { first: numeric.first, value: raw }, zero, { result: chosen, resultType: F64, site }),
      );
      raw = chosen;
    }
    out.add(this.#code.choose(parts, none, other, { result: rest, resultType, site }));
    this.#parts.set(packed.result[whole]!, { ...parts, raw, rest });
  }

  /** Whether `arm` has an instruction beside the one that gives its value. */
  #makesMoreThan({ first, value }: Arm): boolean {
    const { next, result } = this.packed;
    for (let instr = first; instr !== NONE; instr = next[instr]!) if (result[instr] !== value) return true;
    return false;
  }

  #readSlot(read: number, { number, isNumber }: NumberSlots, out: BufferWriter): void {
    const { packed } = this;
    const source = packed.sources[read]!;
    const [raw, cond, rest] = [packed.newValue(), packed.newValue(), packed.newValue()];
    out.add(this.#readOf(source, number, raw, F64));
    out.add(this.#readOf(source, isNumber, cond, BOOLEAN));
    out.add(copyInstruction(packed, read, rest));
    this.#parts.set(packed.result[read]!, { cond, side: THEN, raw, rest, exact: true });
  }

  #readOf(source: IrInstr, slotIndex: number, result: number, resultType: IrType): number {
    return readInstruction(this.packed, { ...source, slotIndex, result, resultType } as IrInstr);
  }

  #writeSlot(write: number, { number, isNumber }: NumberSlots, out: BufferWriter): void {
    const { packed } = this;
    const source = packed.sources[write]!;
    const [test, raw, rest] = this.#apart(packed.operandOf(write, 0), source, out);
    out.push({ ...source, slotIndex: isNumber, value: test } as IrInstr);
    out.push({ ...source, slotIndex: number, value: raw } as IrInstr);
    packed.operands[packed.uses[write]!] = rest;
    out.add(write);
  }

  /** The number test of `value`, which `write` stores, the number, and what holds the value where it is none. */
  #apart(value: number, write: IrInstr, out: BufferWriter): readonly [number, number, number] {
    const { site } = write;
    const add = (arm: Arm): number => {
      out.add(arm.first);
      return arm.value;
    };
    const boxed = this.homes.boxes.get(value);
    if (boxed !== undefined)
      return [
        add(this.#code.constant({ kind: "i32", value: 1 }, BOOLEAN, write)),
        this.#nameOf(boxed),
        add(this.#code.constant({ kind: "null", ty: CARRIER }, CARRIER, write)),
      ];
    const parts = this.#parts.get(value);
    if (parts?.exact) return [parts.cond, parts.raw, parts.rest];
    const rest = parts?.rest ?? value;
    const test = this.#code.intrinsic("js.value.is_number", rest, write);
    if (parts === undefined) {
      const cond = add(test);
      return [cond, add(this.#code.numberWhere(cond, rest, write)), value];
    }
    const [isNumber, raw] = [this.packed.newValue(), this.packed.newValue()];
    const yes = this.#code.constant({ kind: "i32", value: 1 }, BOOLEAN, write);
    out.add(this.#code.choose(parts, yes, test, { result: isNumber, resultType: BOOLEAN, site }));
    const other = this.#code.numberWhere(isNumber, rest, write);
    out.add(this.#code.choose(parts, justValue(parts.raw), other, { result: raw, resultType: F64, site }));
    return [isNumber, raw, rest];
  }

  /** The number test or the unbox `reader` of a value in `parts`. */
  #readNumber(reader: number, parts: Parts, out: BufferWriter): void {
    const { packed } = this;
    const result = packed.result[reader]!;
    const isTest = packed.operationOf(reader) === NUMBER_TEST;
    if (parts.exact && (isTest || this.#numbers.includes(packed.operandOf(reader, 0)))) {
      this.#names.set(result, isTest ? parts.cond : parts.raw);
      return;
    }
    const source = packed.sources[reader] as IrInstrIntrinsic;
    const { resultType, site } = source;
    const number = isTest ? this.#code.constant({ kind: "i32", value: 1 }, BOOLEAN, source) : justValue(parts.raw);
    const other = this.#code.intrinsic(source.id, parts.rest, source);
    out.add(this.#code.choose(parts, number, other, { result, resultType, site }));
  }

  /**
   * Boxes the numbers of the split values among the `count` operands from `start` on again, at the end of `out`: what
   * each of these is then.
   */
  #boxed(start: number, count: number, where: Pick<IrInstr, "site">, out: BufferWriter): ReadonlyMap<number, number> {
    const boxed = new Map<number, number>();
    for (let use = start; use < start + count; use++) {
      const value = this.packed.operands[use]!;
      const parts = boxed.has(value) ? undefined : this.#parts.get(value);
      if (parts) boxed.set(value, this.#code.whole(parts, where, out));
    }
    return boxed;
  }

  /** The arm from `first` on of an `if`, which runs where the number tests of `passed` hold. */
  #arm(first: number, passed: readonly number[]): BufferWriter {
    const depth = this.#numbers.length;
    this.#numbers.push(...passed);
    const out = this.#rewrite(first);
    this.#numbers.length = depth;
    return out;
  }

  #rewriteBranch(branch: number, hasValue: boolean, out: BufferWriter): void {
    const { packed } = this;
    const condition = packed.operandOf(branch, 0);
    const name = this.#nameOf(condition);
    const then = this.#arm(packed.bufferOf(branch, 0), this.homes.tests.of.get(condition) ?? []);
    const otherwise = this.#arm(packed.bufferOf(branch, 1), []);
    if (hasValue) {
      this.#boxArmValue(branch, 1, then);
      this.#boxArmValue(branch, 2, otherwise);
    }
    packed.operands[packed.uses[branch]!] = name;
    packed.firsts[packed.buffers[branch]!] = then.first;
    packed.firsts[packed.buffers[branch]! + 1] = otherwise.first;
    const join = hasValue ? this.homes.joins.get(packed.result[branch]!) : undefined;
    if (join) this.#splitJoin(join, branch, out);
    else out.add(branch);
  }

  /** The value that `branch` has at `place` among its operands is boxed at the end of its arm, or gets its new name. */
  #boxArmValue(branch: number, place: number, arm: BufferWriter): void {
    const { packed } = this;
    const value = packed.operandOf(branch, place);
    const boxed = this.#boxed(packed.uses[branch]! + place, 1, packed.sources[branch]!, arm);
    packed.operands[packed.uses[branch]! + place] = boxed.get(value) ?? this.#nameOf(value);
  }

  #rewrite(first: number): BufferWriter {
    const { packed } = this;
    const out = new BufferWriter(packed);
    for (let instr = first; instr !== NONE; ) {
      const following = packed.next[instr]!;
      this.#rewriteInstruction(instr, out);
      instr = following;
    }
    return out;
  }

  #rewriteInstruction(instr: number, out: BufferWriter): void {
    const { packed } = this;
    const operation = packed.operationOf(instr);
    const flags = packed.flagsOf(instr);
    if (flags & Part.isBranch) {
      this.#rewriteBranch(instr, (flags & Part.isIf) !== 0, out);
      return;
    }
    if (operation === NUMBER_TEST || operation === NUMBER_UNBOX) {
      const parts = this.#parts.get(packed.operandOf(instr, 0));
      if (parts) {
        this.#readNumber(instr, parts, out);
        return;
      }
    }
    if (operation === SLOT_READ || operation === SLOT_WRITE) {
      const slots = this.#numberSlots.get(slotOf(packed, instr));
      if (slots) {
        if (operation === SLOT_READ) this.#readSlot(instr, slots, out);
        else this.#writeSlot(instr, slots, out);
        return;
      }
    }
    if (isNeedlessShortcut(packed, instr, this.#parts)) this.#missShortcut(instr);
    else this.#rewriteUses(instr, out);
    out.add(instr);
  }

  #missShortcut(shortcut: number): void {
    const { result, resultType, site } = this.packed.sources[shortcut]!;
    const value = { kind: "i32", value: I31_DIFFERENCE_MISS } as const;
    replaceInstruction(this.packed, shortcut, { kind: "const", value, result, resultType, site });
  }

  #rewriteUses(instr: number, out: BufferWriter): void {
    const { packed } = this;
    const [start, count] = [packed.uses[instr]!, packed.useCount[instr]!];
    const boxed = this.#boxed(start, count, packed.sources[instr]!, out);
    for (let place = 0; place < packed.bufferCount[instr]!; place++) {
      const { first } = this.#rewrite(packed.bufferOf(instr, place));
      packed.firsts[packed.buffers[instr]! + place] = first;
    }
    renameOperands(packed, start, count, boxed);
    // The value a loop tests gets its name in the loop.
    renameOperands(packed, start, count, this.#names);
  }
}

/** What `packed` keeps apart, if it has numbers in boxes. */
function homesIn(packed: PackedFunction): Homes | undefined {
  const boxes = numberBoxes(packed);
  if (boxes.size === 0) return undefined;
  const joins = numberJoins(packed, boxes);
  const slots = numberSlots(packed, (value) => boxes.has(value) || joins.has(value));
  if (joins.size === 0 && slots.size === 0) return undefined;
  let tests: NumberTests;
  let before: number;
  do {
    before = joins.size;
    tests = testedAsNumbers(packed, new Set(joins.keys()), slots);
    for (const value of joins.keys()) if (!tests.tested.has(value) || tests.boxes.has(value)) joins.delete(value);
  } while (joins.size !== before);
  return joins.size > 0 || slots.size > 0 ? { boxes, joins, slots, tests } : undefined;
}

/**
 * (#9048) A computation with an unknown operand is an `if`: the sum of two numbers, boxed, or what the general addition
 * answers. The next operation tests that value for a number and unboxes it. Here such an `if` becomes two with its
 * condition, one for the number and one for the other value, and (#9066) a local variable that holds such values
 * becomes three, so between an operation that gives a number and one that takes it there is no box.
 */
export function splitNumbers(fn: IrFunction): IrFunction {
  const homes = fn.asyncPlan ? undefined : homesIn(readingOf(fn));
  return homes ? onPacked(fn, (packed) => new NumberSplitter(packed, homes).run()) : fn;
}
