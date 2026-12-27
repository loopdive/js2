// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { verifyIrIntrinsicSignature } from "../analysis/intrinsics.js";
import { isOpenJoin } from "../analysis/number-homes.js";
import { irValueTypes } from "../analysis/value-types.js";
import { isPlainCarrier } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrIntrinsic, IrValueId } from "../core/nodes.js";
import { BufferWriter, readInstruction } from "../packed/buffer-writer.js";
import { copyInstruction, renameEverywhere, recastInstruction } from "../packed/edits.js";
import { Part } from "../packed/fixed-parts.js";
import { operation } from "../packed/operations.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { onPacked, readingOf } from "../packed/reading.js";

/** (#9048) ToNumber of a value that is no object, or of one as NaN: the unbox runs no code of the program. */
export type ProjectedConversion = "js.value.to_boolean" | "js.number.unbox";

const RAW_WASM = operation("raw.wasm");
const BOOLEAN_BOX = operation("js.boolean.box");
const IS_ZERO = operation("i32.eqz");

/** Such a conversion is pure and observes the evaluated SSA snapshot. Each nested arm,
 * loop or exception buffer can reuse dominating tests but publishes no facts
 * to its siblings. A fresh read of a mutable location has its own SSA id. */
export function projectConversion(fn: IrFunction, id: ProjectedConversion, nativeBoolean = false): IrFunction {
  if (fn.asyncPlan) return fn;
  const demand = new ConversionDemand(readingOf(fn), operation(id), nativeBoolean);
  return demand.isWorthwhile ? onPacked(fn, (packed) => new Projection(packed, demand).run()) : fn;
}

/**
 * Which conversions of a kind there are, and which `if`s have no other user. Demand goes backwards only when every use
 * is the conversion. A second arm using the same value counts twice. A mixed use or an ungrounded cycle leaves an
 * outstanding use and keeps the full value.
 */
class ConversionDemand {
  /** The conversions, in program order. */
  readonly #tests: number[] = [];
  readonly #isTest: Uint8Array;
  /** For the value of each `if` that nothing but conversions read: one of these. */
  readonly #projected: Int32Array;
  /** The boolean in each box, or `NONE`. */
  readonly #booleans: Int32Array;
  readonly #hasBooleans: boolean;
  /** The values that are 0 or 1. The Boolean brand alone is not a proof of a physical 0/1 bit. */
  readonly #bits: Uint8Array;
  #projectedCount = 0;

  constructor(
    private readonly packed: PackedFunction,
    private readonly conversion: number,
    nativeBoolean: boolean,
  ) {
    this.#isTest = new Uint8Array(packed.instrCount);
    this.#projected = new Int32Array(packed.valueRange).fill(NONE);
    this.#booleans = new Int32Array(packed.valueRange).fill(NONE);
    this.#bits = new Uint8Array(packed.valueRange);
    const order = packed.inOrder();
    for (const instr of order) {
      if (packed.operationOf(instr) !== conversion || !this.#isPlain(instr)) continue;
      this.#tests.push(instr);
      this.#isTest[instr] = 1;
    }
    const isOpaque = order.some((instr) => packed.operationOf(instr) === RAW_WASM);
    this.#hasBooleans = this.#tests.length > 0 && nativeBoolean && !isOpaque && this.#findBooleans(order);
    if (this.#tests.length > 0) this.#project(order);
  }

  get isWorthwhile(): boolean {
    return this.#tests.length > 1 || this.#projectedCount > 0 || (this.#tests.length > 0 && this.#hasBooleans);
  }

  isTest(instr: number): boolean {
    return this.#isTest[instr] === 1;
  }

  /** The conversion that the `if` with this value answers from now on, or `NONE`. */
  projectionOf(value: number): number {
    return this.#projected[value]!;
  }

  booleanIn(carrier: number): number {
    return this.#booleans[carrier]!;
  }

  isBit(value: number): boolean {
    return this.#bits[value] === 1;
  }

  /** Whether the operation at `instr` has the types of its contract, known ones, and no identity. */
  #isPlain(instr: number): boolean {
    const { packed } = this;
    if (packed.alloc[instr] !== NONE) return false;
    const types = irValueTypes(packed.fn);
    return (
      verifyIrIntrinsicSignature(packed.sources[instr] as IrInstrIntrinsic, types).length === 0 &&
      types.has(packed.operandOf(instr, 0) as IrValueId)
    );
  }

  /** Whether there is a box of a boolean. */
  #findBooleans(order: Int32Array): boolean {
    const { packed } = this;
    let any = false;
    for (const instr of order) {
      const does = packed.operationOf(instr);
      if (does === BOOLEAN_BOX && this.#isPlain(instr)) {
        this.#booleans[packed.result[instr]!] = packed.operandOf(instr, 0);
        any = true;
      } else if (this.#answersBit(instr, does)) this.#bits[packed.result[instr]!] = 1;
    }
    return any;
  }

  #answersBit(instr: number, does: number): boolean {
    const { packed } = this;
    const source = packed.sources[instr]!;
    const type = source.resultType;
    if (type?.kind !== "val" || type.val.kind !== "i32" || type.val.boolean || packed.alloc[instr] !== NONE)
      return false;
    return does === IS_ZERO || (source.kind === "binary" && /^(i32|f64)\.(eq|ne|lt|gt|le|ge)(_s|_u)?$/.test(source.op));
  }

  /** Whether it is an `if` whose value could be the answer of a conversion instead. */
  #isCandidate(instr: number): boolean {
    const { packed } = this;
    if (!(packed.flagsOf(instr) & Part.isIf) || packed.alloc[instr] !== NONE) return false;
    return isPlainCarrier(packed.sources[instr]!.resultType) && isOpenJoin(packed, instr);
  }

  #project(order: Int32Array): void {
    const { packed } = this;
    /** The `if` that gives each candidate, and how many of its uses are no conversion so far. */
    const joins = new Int32Array(packed.valueRange).fill(NONE);
    const uses = new Int32Array(packed.valueRange);
    for (const instr of order) {
      if (this.#isCandidate(instr)) joins[packed.result[instr]!] = instr;
      const start = packed.uses[instr]!;
      for (let use = start; use < start + packed.useCount[instr]!; use++) uses[packed.operands[use]!]!++;
    }
    for (let block = 0; block < packed.blockCount; block++) {
      const start = packed.blockUses[block]!;
      for (let use = start; use < start + packed.blockUseCount[block]!; use++) joins[packed.operands[use]!] = NONE;
    }
    const types = irValueTypes(packed.fn);
    const pending: number[] = [];
    const consume = (value: number, test: number): void => {
      const join = joins[value]!;
      if (join === NONE || --uses[value]! > 0) return;
      // A legal join can hide an arm with a different logical carrier. Both
      // new intrinsic arguments must satisfy the direct externref contract.
      for (const place of [1, 2]) if (!isPlainCarrier(types.get(packed.operandOf(join, place) as IrValueId))) return;
      this.#projected[value] = test;
      this.#projectedCount++;
      pending.push(join);
    };
    for (const test of this.#tests) consume(packed.operandOf(test, 0), test);
    for (const join of pending)
      for (const place of [1, 2]) consume(packed.operandOf(join, place), this.#projected[packed.result[join]!]!);
  }
}

class Projection {
  readonly #names = new Map<number, number>();
  /** The answer of a conversion at hand for each carrier, or `NONE`. */
  readonly #answers: Int32Array;
  /** The carriers with an answer, in the order they got it: a buffer drops its own when the walk leaves it. */
  readonly #answered: number[] = [];
  /** The conditions whose arms the walk is in, and which arm it is. */
  readonly #conditions = new Map<number, boolean>();
  #folded = false;

  constructor(
    private readonly packed: PackedFunction,
    private readonly demand: ConversionDemand,
  ) {
    this.#answers = new Int32Array(packed.valueRange).fill(NONE);
  }

  run(): boolean {
    const { packed } = this;
    for (let block = 0; block < packed.blockCount; block++) {
      const { first } = this.#buffer(packed.blockFirst[block]!);
      packed.blockFirst[block] = first;
      this.#leave(0);
    }
    renameEverywhere(packed, this.#names);
    return this.#names.size > 0 || this.#folded;
  }

  /** Forgets all answers but the first `count`. */
  #leave(count: number): void {
    while (this.#answered.length > count) this.#answers[this.#answered.pop()!] = NONE;
  }

  /** Rewrites a buffer, whose answers stay until the caller leaves it. */
  #buffer(first: number): BufferWriter {
    const { packed } = this;
    const out = new BufferWriter(packed);
    for (let instr = first; instr !== NONE; ) {
      const following = packed.next[instr]!;
      if (this.demand.isTest(instr)) this.#convert(instr, out);
      else {
        if (packed.flagsOf(instr) & Part.isBranch) this.#branch(instr);
        else this.#nested(instr);
        out.add(instr);
      }
      instr = following;
    }
    return out;
  }

  #nested(instr: number): void {
    const { packed } = this;
    for (let place = 0; place < packed.bufferCount[instr]!; place++) {
      const depth = this.#answered.length;
      const { first } = this.#buffer(packed.bufferOf(instr, place));
      packed.firsts[packed.buffers[instr]! + place] = first;
      this.#leave(depth);
    }
  }

  #convert(test: number, out: BufferWriter): void {
    const { packed } = this;
    const [carrier, result] = [packed.operandOf(test, 0), packed.result[test]!];
    const known = this.#answerFor(carrier);
    if (known !== NONE) {
      this.#names.set(result, known);
      return;
    }
    const answer = this.#emitTest(test, carrier, result, out);
    if (answer !== result) this.#names.set(result, answer);
    this.#answers[carrier] = answer;
    this.#answered.push(carrier);
  }

  /** What a conversion of `carrier` answers, if that is at hand. */
  #answerFor(carrier: number): number {
    return this.demand.projectionOf(carrier) === NONE ? this.#answers[carrier]! : carrier;
  }

  #branch(branch: number): void {
    const { packed } = this;
    const result = packed.result[branch]!;
    const test = result === NONE ? NONE : this.demand.projectionOf(result);
    const condition = packed.operandOf(branch, 0);
    const outside = this.#conditions.get(condition);
    for (const arm of [0, 1]) {
      const depth = this.#answered.length;
      this.#conditions.set(condition, arm === 0);
      const out = this.#buffer(packed.bufferOf(branch, arm));
      if (test !== NONE) this.#projectArm(branch, 1 + arm, test, out);
      packed.firsts[packed.buffers[branch]! + arm] = out.first;
      this.#leave(depth);
    }
    if (outside === undefined) this.#conditions.delete(condition);
    else this.#conditions.set(condition, outside);
    if (test === NONE) return;
    const { resultType } = packed.sources[test]!;
    recastInstruction(packed, branch, { ...packed.sources[branch]!, resultType } as IrInstr);
  }

  /** The value of an arm, which `branch` has at `place` among its operands, is converted at the end of the arm. */
  #projectArm(branch: number, place: number, test: number, out: BufferWriter): void {
    const { packed } = this;
    const carrier = packed.operandOf(branch, place);
    const known = this.#answerFor(carrier);
    const answer = known === NONE ? this.#emitTest(test, carrier, packed.newValue(), out) : known;
    packed.operands[packed.uses[branch]! + place] = answer;
  }

  /** Emits the conversion of `carrier` as `test` does it, into `result` unless the answer is at hand. */
  #emitTest(test: number, carrier: number, result: number, out: BufferWriter): number {
    const { packed, demand } = this;
    const boolean = demand.booleanIn(carrier);
    if (boolean === NONE) {
      const isItself = result === packed.result[test];
      const conversion = isItself ? test : copyInstruction(packed, test, result);
      packed.operands[packed.uses[conversion]!] = carrier;
      out.add(conversion);
      return result;
    }
    this.#folded = true;
    const known = this.#conditions.get(boolean);
    if (known === undefined && demand.isBit(boolean)) return boolean;
    const { resultType } = packed.sources[test]!;
    if (known !== undefined) {
      const value = { kind: "i32", value: Number(known) } as const;
      out.push({ kind: "const", value, result: result as IrValueId, resultType });
      return result;
    }
    const inverted = packed.newValue();
    out.add(this.#isZero(boolean, inverted, resultType));
    out.add(this.#isZero(inverted, result, resultType));
    return result;
  }

  #isZero(value: number, result: number, resultType: IrInstr["resultType"]): number {
    const rand = value as IrValueId;
    return readInstruction(this.packed, {
      kind: "unary",
      op: "i32.eqz",
      rand,
      result: result as IrValueId,
      resultType,
    });
  }
}
