// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * How far from 0 a number is where a branch around it has checked that (#9526): behind `Math.abs(n) <= 2 ** 30`, both
 * `n` and `n - 1` are finite, and a counter that stays below one of them has an end. Neither has to be an integer, so a
 * range of integers cannot say this. `checkLoopBounds` puts that check in front of a loop; a call of
 * `Math.abs` in the source is an intrinsic and not one of these.
 */
import type { IrFunction, IrInstrBinary, IrValueId } from "../core/nodes.js";
import { Held, Kind, Op } from "../packed/codes.js";
import type { Definitions } from "../packed/definitions.js";
import { Part } from "../packed/fixed-parts.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { readingOf } from "../packed/reading.js";
import type { IntegerRange } from "./integer-range.js";
import { unguarded, type SlotSsa, type SlotValue } from "./slot-ssa.js";
import { decidedComparisons, testedRelationOf } from "./slot-tests.js";

/** What keeps one number: a value, or what every read of a slot sees that nothing has written to since. */
type Holder = IrValueId | SlotValue;

/** The numbers that the branches around a place have checked. */
type Checks = ReadonlyMap<Holder, number>;

const NOTHING_CHECKED: Checks = new Map();

/** Operands that are used twice would double the work at each step. */
const MAX_DEPTH = 8;

export class CheckedMagnitudes {
  /** What holds at each comparison that has a check around it. */
  private readonly checksAt = new Map<IrValueId, Checks>();

  constructor(
    fn: IrFunction,
    private readonly defs: Definitions,
    private readonly reaching: SlotSsa["reaching"],
    private readonly rangeOf: (value: IrValueId) => IntegerRange | undefined,
  ) {
    const packed = readingOf(fn);
    for (let block = 0; block < packed.blockCount; block++)
      this.walk(packed, packed.blockFirst[block]!, NOTHING_CHECKED);
  }

  /** The greatest magnitude that `value` can have at `comparison`, which reads it. It is not NaN then. */
  at(comparison: IrValueId, value: IrValueId): number | undefined {
    const checks = this.checksAt.get(comparison);
    const magnitude = checks ? this.magnitudeOf(value, checks, MAX_DEPTH) : Infinity;
    return Number.isFinite(magnitude) ? magnitude : undefined;
  }

  private walk(packed: PackedFunction, first: number, checks: Checks): void {
    for (let instr = first; instr !== NONE; instr = packed.next[instr]!) {
      const start = packed.buffers[instr]!;
      const count = packed.bufferCount[instr]!;
      const condition = packed.flagsOf(instr) & Part.isBranch ? packed.operandOf(instr, 0) : undefined;
      if (checks !== NOTHING_CHECKED && packed.kindOf(instr) === Kind.binary)
        this.checksAt.set(packed.result[instr]! as IrValueId, checks);
      for (let arm = 0; arm < count; arm++) {
        const behind = condition === undefined ? checks : this.checksBehind(condition, arm === 0, checks);
        this.walk(packed, packed.firsts[start + arm]!, behind);
      }
    }
  }

  private checksBehind(condition: IrValueId, holds: boolean, checks: Checks): Checks {
    const added = [...decidedComparisons(condition, holds, this.defs)].flatMap(([comparison, isTrue]) =>
      this.checkOf(comparison, isTrue),
    );
    return added.length > 0 ? new Map([...checks, ...added]) : checks;
  }

  /** `abs(x) <= limit`, in any of its forms that no NaN passes. */
  private checkOf({ op, lhs, rhs }: IrInstrBinary, holds: boolean): readonly (readonly [Holder, number])[] {
    const relation = holds ? testedRelationOf(op) : undefined;
    if (!relation || relation === "ne") return [];
    const isUpper = relation === "lt" || relation === "le";
    const [magnitude, limit] = isUpper ? [lhs, rhs] : [rhs, lhs];
    const number = this.defs.operandUnder(Op["f64.abs"], magnitude);
    // Reading a bound makes the optimizer depend on its value. Only abs checks need it.
    if (number === undefined) return [];
    const constant = this.constantOf(limit);
    return constant === undefined ? [] : [[this.holderOf(number), constant]];
  }

  private holderOf(value: IrValueId): Holder {
    const def = this.reaching.get(value);
    const seen = def && unguarded(def);
    return seen?.kind === "write" || seen?.kind === "merge" ? seen : value;
  }

  private constantOf(value: IrValueId): number | undefined {
    return this.defs.constantIn(value) === Held.f64 ? this.defs.constantOf(value) : undefined;
  }

  /** Infinity where nothing is known. The rounding of f64 keeps the order, so it rounds no magnitude past its limit. */
  private magnitudeOf(value: IrValueId, checks: Checks, depth: number): number {
    const range = this.rangeOf(value);
    if (range) return Math.max(-range.min, range.max);
    const known = checks.get(this.holderOf(value)) ?? this.constantOf(value);
    if (known !== undefined) return Math.abs(known);
    const operator = this.defs.operationOf(value);
    const isSum = operator === Op["f64.add"] || operator === Op["f64.sub"];
    if (depth === 0 || (!isSum && operator !== Op["f64.mul"])) return Infinity;
    const left = this.magnitudeOf(this.defs.operandOf(value, 0), checks, depth - 1);
    const right = this.magnitudeOf(this.defs.operandOf(value, 1), checks, depth - 1);
    return isSum ? left + right : left * right;
  }
}
