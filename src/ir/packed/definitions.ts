// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9925) What defines each value of a function, by the value. It is a copy: a step that changes the columns can go on
 * asking what the function was before.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { rememberedByFunction } from "../analysis/function-answers.js";
import { Held, heldIn, Kind } from "./codes.js";
import { Part, type FixedParts } from "./fixed-parts.js";
import { NONE, type PackedFunction } from "./packed-function.js";
import { readingOf } from "./reading.js";

/** The first operands of an instruction, which are all of those that compute numbers. */
const MOST_OPERANDS = 3;

/** Answers the instruction that defines a value. */
export type DefinitionOf = Pick<ReadonlyMap<IrValueId, IrInstr>, "get">;

export class Definitions {
  /** Larger than every value. */
  readonly range: number;
  /** The values that instructions define, in the order in which they get them. */
  readonly order: Int32Array;
  /** The fixed part of the instruction that defines each value, or `NONE`: for a parameter, and for no value. */
  readonly #part: Int32Array;
  readonly #operands: Int32Array;
  readonly #held: Uint8Array;
  readonly #parts: FixedParts;
  readonly #instrs: IrInstr[] = [];
  #count = 0;

  constructor(packed: PackedFunction) {
    const { params, blocks } = packed.fn;
    this.range = packed.allValues;
    this.#parts = packed.parts;
    this.#part = new Int32Array(this.range).fill(NONE);
    this.#operands = new Int32Array(this.range * MOST_OPERANDS).fill(NONE);
    this.#held = new Uint8Array(this.range);
    const order = new Int32Array(this.range);
    for (const { value, type } of params) this.#held[value] = heldIn(type);
    for (const { blockArgs, blockArgTypes } of blocks)
      for (let index = 0; index < blockArgs.length; index++)
        this.#held[blockArgs[index]!] = heldIn(blockArgTypes[index]);
    for (let block = 0; block < packed.blockCount; block++) this.#read(packed, packed.blockFirst[block]!, order);
    this.order = order.subarray(0, this.#count);
  }

  #read(packed: PackedFunction, first: number, order: Int32Array): void {
    for (let instr = first; instr !== NONE; instr = packed.next[instr]!) {
      const start = packed.buffers[instr]!;
      const count = packed.bufferCount[instr]!;
      // The body of such a loop runs in front of its condition.
      const isBackwards =
        packed.kindOf(instr) === Kind["while.loop"] && !(packed.flagsOf(instr) & Part.startsWithCondition);
      for (let buffer = 0; buffer < count; buffer++)
        this.#read(packed, packed.firsts[start + (isBackwards ? count - 1 - buffer : buffer)]!, order);
      const value = packed.result[instr]!;
      if (value === NONE) continue;
      order[this.#count++] = value;
      const part = packed.part[instr]!;
      this.#part[value] = part;
      this.#held[value] = packed.parts.held.at[part]!;
      this.#instrs[value] = packed.sources[instr]!;
      const uses = packed.uses[instr]!;
      const known = Math.min(packed.useCount[instr]!, MOST_OPERANDS);
      for (let index = 0; index < known; index++)
        this.#operands[value * MOST_OPERANDS + index] = packed.operands[uses + index]!;
    }
  }

  /** What `value` is held in. */
  heldIn(value: IrValueId): number {
    return this.#held[value] ?? Held.none;
  }

  isF64(value: IrValueId): boolean {
    return this.#held[value] === Held.f64;
  }

  /** The kind of the instruction that defines `value`, or `NONE`. */
  kindOf(value: IrValueId): number {
    const part = this.#part[value] ?? NONE;
    return part === NONE ? NONE : this.#parts.kind.at[part]!;
  }

  /** What the instruction that defines `value` does, see `operation`, or `NONE`. */
  operationOf(value: IrValueId): number {
    const part = this.#part[value] ?? NONE;
    return part === NONE ? NONE : this.#parts.operation.at[part]!;
  }

  /** The slot that `value` was read from, or `NONE`. */
  slotOf(value: IrValueId): number {
    const part = this.#part[value] ?? NONE;
    return part === NONE ? NONE : this.#parts.slot.at[part]!;
  }

  /** One of the first three operands of the instruction that defines `value`. */
  operandOf(value: IrValueId, index: number): IrValueId {
    return this.#operands[value * MOST_OPERANDS + index]! as IrValueId;
  }

  /** What `operator`, which has one operand, answers `value` for, or `undefined`. */
  operandUnder(operator: number, value: IrValueId): IrValueId | undefined {
    return this.operationOf(value) === operator ? this.operandOf(value, 0) : undefined;
  }

  /** What `value` is held in if it is a constant, or `Held.none`. */
  constantIn(value: IrValueId): number {
    const part = this.#part[value] ?? NONE;
    return part === NONE ? Held.none : this.#parts.constantIn.at[part]!;
  }

  /** The number that a constant is; a truth value is 0 or 1. NaN for any other value. */
  constantOf(value: IrValueId): number {
    const part = this.#part[value] ?? NONE;
    return part === NONE ? NaN : this.#parts.constantOf(part);
  }

  /** The instruction that defines `value`, as an object. */
  get(value: IrValueId): IrInstr | undefined {
    return this.#instrs[value];
  }
}

/** The definitions of `fn`, found once for all who ask. */
export const definitionsIn = rememberedByFunction((fn) => new Definitions(readingOf(fn)));
