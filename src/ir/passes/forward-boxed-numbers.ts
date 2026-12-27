// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { verifyIrIntrinsicSignature } from "../analysis/intrinsics.js";
import { irValueTypes } from "../analysis/value-types.js";
import { isPlainCarrier } from "../core/node-questions.js";
import type { IrFunction, IrInstrIntrinsic, IrValueId } from "../core/nodes.js";
import { renameEverywhere, replaceInstruction } from "../packed/edits.js";
import { operation } from "../packed/operations.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { onPacked, readingOf } from "../packed/reading.js";
import { F64 } from "./new-values.js";

/** What a carrier was made from. */
const Boxed = { nothing: 0, number: 1, boolean: 2, string: 3 } as const;

const TO_EXTERNREF = operation("coerce.to_externref");
const NUMBER_BOX = operation("js.number.box");
const BOOLEAN_BOX = operation("js.boolean.box");
const NUMBER_UNBOX = operation("js.number.unbox");
const AS_STRING = operation("js.value.as_string");

/**
 * The native number carrier stores either an exact signed i31 or the original
 * f64 (including -0). Its inverse can use the same SSA snapshot even across
 * effects. Never chase a mutable home or substitute a new read of its value.
 * (#8941) A boolean box gives back its ToNumber, 0 or 1. (#9133) The carrier of
 * a string is the string.
 * Hygiene drops a box only when the last carrier consumer is gone.
 */
export function forwardBoxedNumbers(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const found = new ForwardedBoxes(readingOf(fn));
  return found.areNone ? fn : onPacked(fn, (packed) => found.forward(packed));
}

/** What the conversions of a function give back that a box in front of them took. */
class ForwardedBoxes {
  /** For each carrier the kind of what is in it, and the value itself. */
  readonly #kinds: Uint8Array;
  readonly #contents: Int32Array;
  readonly #names = new Map<number, number>();
  /** The conversions of a boolean to a number, and the booleans. */
  readonly #converted: { readonly instr: number; readonly boolean: number }[] = [];

  constructor(packed: PackedFunction) {
    this.#kinds = new Uint8Array(packed.valueRange);
    this.#contents = new Int32Array(packed.valueRange).fill(NONE);
    const types = irValueTypes(packed.fn);
    for (const instr of packed.inOrder()) {
      const does = packed.operationOf(instr);
      if (does === TO_EXTERNREF) this.#copy(packed, instr, types);
      else if (does === NUMBER_BOX || does === BOOLEAN_BOX || does === NUMBER_UNBOX || does === AS_STRING) {
        if (verifyIrIntrinsicSignature(packed.sources[instr] as IrInstrIntrinsic, types).length > 0) continue;
        const value = packed.operandOf(instr, 0);
        if (does === NUMBER_BOX) this.#box(packed.result[instr]!, value, Boxed.number);
        else if (does === BOOLEAN_BOX) this.#box(packed.result[instr]!, value, Boxed.boolean);
        else this.#unbox(instr, packed.result[instr]!, value, does === AS_STRING);
      }
    }
  }

  get areNone(): boolean {
    return this.#names.size === 0 && this.#converted.length === 0;
  }

  forward(packed: PackedFunction): true {
    renameEverywhere(packed, this.#names);
    for (const { instr, boolean } of this.#converted) {
      const { result, site } = packed.sources[instr]!;
      const rand = boolean as IrValueId;
      const number = { kind: "unary", op: "f64.convert_i32_s", rand, result, resultType: F64, site } as const;
      replaceInstruction(packed, instr, number);
    }
    return true;
  }

  #nameOf(value: number): number {
    return this.#names.get(value) ?? value;
  }

  #box(carrier: number, value: number, kind: number): void {
    this.#kinds[carrier] = kind;
    this.#contents[carrier] = this.#nameOf(value);
  }

  /**
   * A narrowed use may copy a carrier into a fresh externref. A known
   * number box already is an externref, so this copy preserves its payload.
   */
  #copy(packed: PackedFunction, instr: number, types: ReturnType<typeof irValueTypes>): void {
    if (!isPlainCarrier(packed.sources[instr]!.resultType)) return;
    const [value, copy] = [packed.operandOf(instr, 0), packed.result[instr]!];
    const type = types.get(value as IrValueId);
    const kind = this.#kinds[value]!;
    if (kind === Boxed.nothing) {
      if (type?.kind === "string") this.#box(copy, value, Boxed.string);
      return;
    }
    this.#kinds[copy] = kind;
    this.#contents[copy] = this.#contents[value]!;
    // Keep the original SSA carrier visible to the later box-sinking pass.
    // A copy in front of a guard would otherwise pin its box on both paths.
    if (kind === Boxed.number && isPlainCarrier(type)) this.#names.set(copy, this.#nameOf(value));
  }

  #unbox(instr: number, result: number, carrier: number, asString: boolean): void {
    const kind = this.#kinds[carrier]!;
    if (kind === Boxed.nothing || (kind === Boxed.string) !== asString) return;
    const content = this.#contents[carrier]!;
    if (kind === Boxed.boolean) this.#converted.push({ instr, boolean: content });
    else this.#names.set(result, content);
  }
}
