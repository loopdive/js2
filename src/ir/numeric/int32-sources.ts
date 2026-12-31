// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10764) What a function's f64s that are int32s, or sums of int32s, are made of, so that their i32 needs no conversion. */
import type { IrFunctionBuilder } from "../builder.js";
import { type IrBinop, irVal, type IrValueId } from "../nodes.js";

const I32 = irVal({ kind: "i32" });

const WORD_OPERATORS: Partial<Record<IrBinop, IrBinop>> = { "f64.add": "i32.add", "f64.sub": "i32.sub" };

export class Int32Sources {
  /** A value never changes, so the i32 counts wherever the f64 does. */
  readonly #widened = new Map<IrValueId, IrValueId>();
  /** What emits the low 32 bits of a constant or a sum. */
  readonly #emitted = new Map<IrValueId, () => IrValueId>();

  constructor(private readonly builder: IrFunctionBuilder) {}

  noteWidened(number: IrValueId, word: IrValueId): void {
    this.#widened.set(number, word);
  }

  noteConstant(number: IrValueId, value: number): void {
    if (Object.is(value | 0, value))
      this.#emitted.set(number, () => this.builder.emitConst({ kind: "i32", value }, I32));
  }

  noteBinary(number: IrValueId, op: IrBinop, lhs: IrValueId, rhs: IrValueId): void {
    const ofWords = WORD_OPERATORS[op];
    if (!ofWords || !this.#isKnown(lhs) || !this.#isKnown(rhs)) return;
    this.#emitted.set(number, () => this.builder.emitBinary(ofWords, this.emit(lhs), this.emit(rhs), I32));
  }

  /** The i32 that `number` was widened from. */
  wordOf(number: IrValueId): IrValueId | undefined {
    return this.#widened.get(number);
  }

  /** The i32 of `number`, which is known to be an int32. */
  emit(number: IrValueId): IrValueId {
    return this.#emitted.get(number)?.() ?? this.builder.emitUnary("i32.trunc_sat_f64_s", number, I32);
  }

  #isKnown(number: IrValueId): boolean {
    return this.#widened.has(number) || this.#emitted.has(number);
  }
}
