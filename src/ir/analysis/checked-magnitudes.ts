// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * How far from 0 a number is where a branch around it has checked that (#9526): behind `Math.abs(n) <= 2 ** 30`, both
 * `n` and `n - 1` are finite, and a counter that stays below one of them has an end. Neither has to be an integer, so a
 * range of integers cannot say this. The front end emits that check in front of a loop (`lowerCheckedCounterLoop`); a call of
 * `Math.abs` in the source is an intrinsic and not one of these.
 */
import {
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrValueId,
} from "../core/nodes.js";
import { counterRelationOf } from "./counter-bounds.js";
import type { IntegerRange } from "./integer-range.js";
import { unguarded, type SlotSsa, type SlotValue } from "./slot-ssa.js";
import { decidedComparisons } from "./slot-tests.js";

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
    private readonly defs: ReadonlyMap<IrValueId, IrInstr>,
    private readonly reaching: SlotSsa["reaching"],
    private readonly rangeOf: (value: IrValueId) => IntegerRange | undefined,
  ) {
    for (const { instrs } of fn.blocks) this.walk(instrs, NOTHING_CHECKED);
  }

  /** The greatest magnitude that `value` can have at `comparison`, which reads it. It is not NaN then. */
  at(comparison: IrValueId, value: IrValueId): number | undefined {
    const checks = this.checksAt.get(comparison);
    const magnitude = checks ? this.magnitudeOf(value, checks, MAX_DEPTH) : Infinity;
    return Number.isFinite(magnitude) ? magnitude : undefined;
  }

  private walk(buffer: readonly IrInstr[], checks: Checks): void {
    for (const instr of buffer) {
      if (instr.kind === "if" || instr.kind === "if.stmt") {
        this.walk(instr.then, this.checksBehind(instr.cond, true, checks));
        this.walk(instr.else, this.checksBehind(instr.cond, false, checks));
        continue;
      }
      if (instr.kind === "binary" && checks !== NOTHING_CHECKED) this.checksAt.set(instr.result!, checks);
      forEachNestedBuffer(instr, (nested) => this.walk(nested, checks));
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
    const relation = holds ? counterRelationOf(op) : undefined;
    const isUpper = relation === "lt" || relation === "le";
    const [magnitude, limit] = isUpper ? [lhs, rhs] : [rhs, lhs];
    const checked = this.defs.get(magnitude);
    const constant = this.constantOf(limit);
    if (!relation || constant === undefined || checked?.kind !== "unary" || checked.op !== "f64.abs") return [];
    return [[this.holderOf(checked.rand), constant]];
  }

  private holderOf(value: IrValueId): Holder {
    const def = this.reaching.get(value);
    const seen = def && unguarded(def);
    return seen?.kind === "write" || seen?.kind === "merge" ? seen : value;
  }

  private constantOf(value: IrValueId): number | undefined {
    const def = this.defs.get(value);
    return def?.kind === "const" && def.value.kind === "f64" ? def.value.value : undefined;
  }

  /** Infinity where nothing is known. The rounding of f64 keeps the order, so it rounds no magnitude past its limit. */
  private magnitudeOf(value: IrValueId, checks: Checks, depth: number): number {
    const range = this.rangeOf(value);
    if (range) return Math.max(-range.min, range.max);
    const known = checks.get(this.holderOf(value)) ?? this.constantOf(value);
    if (known !== undefined) return Math.abs(known);
    const def = this.defs.get(value);
    if (depth === 0 || def?.kind !== "binary") return Infinity;
    const operands = (): [number, number] => [
      this.magnitudeOf(def.lhs, checks, depth - 1),
      this.magnitudeOf(def.rhs, checks, depth - 1),
    ];
    if (def.op === "f64.add" || def.op === "f64.sub") return operands().reduce((left, right) => left + right);
    return def.op === "f64.mul" ? operands().reduce((left, right) => left * right) : Infinity;
  }
}
