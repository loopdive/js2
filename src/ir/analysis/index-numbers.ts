// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10028) Which numbers of a function only make indexes, such as `y * width + x` of three int32, whose product f64 may
 * round. An i64 answers for them, although it holds another number then: where the two differ, both are too far from 0
 * for an index, and on the same side of it.
 */
import type { IrInstr, IrInstrBinary, IrInstrUnary, IrValueId } from "../core/nodes.js";
import type { FunctionUses } from "./function-uses.js";
import type { IntegerRange } from "./integer-range.js";
import type { IntegerRanges } from "./value-ranges.js";
import { isArithmetic } from "./word-operations.js";

/** A number as f64 computes it, and as i64 does. */
interface Magnitude {
  /** Neither is further from 0. */
  readonly most: number;
  /** Where they differ, neither is closer to 0. */
  readonly apartFrom: number;
}

/** An i64 has room for more, by more than what the sums and products of these bounds are rounded. */
const MOST = 2 ** 62 + 2 ** 61;
/** Every index is below. */
const NO_INDEX = 2 ** 31;

export class IndexNumbers {
  private readonly magnitudes = new Map<IrValueId, Magnitude | undefined>();
  private readonly found = new Map<IrValueId, boolean>();

  /** `indexes`: the conversions to an i32 that only make an index. */
  constructor(
    private readonly ranges: IntegerRanges,
    private readonly uses: FunctionUses,
    private readonly indexes: ReadonlySet<IrInstrUnary>,
  ) {}

  has(number: IrValueId): boolean {
    let answer = this.found.get(number);
    if (answer === undefined) {
      const def = this.ranges.defs.get(number);
      answer = def !== undefined && isArithmetic(def) && this.makesIndex(number) && this.isApart(number);
      this.found.set(number, answer);
    }
    return answer;
  }

  private makesIndex(number: IrValueId): boolean {
    const users = this.uses.users.get(number) ?? [];
    const isIndex = (user: IrInstr): boolean =>
      user.kind === "unary" ? this.indexes.has(user) : isArithmetic(user) && this.has(user.result!);
    return !this.uses.passedOn.has(number) && users.every(isIndex);
  }

  private isApart(number: IrValueId): boolean {
    const magnitude = this.magnitudeOf(number);
    return magnitude !== undefined && magnitude.apartFrom >= NO_INDEX;
  }

  private magnitudeOf(number: IrValueId): Magnitude | undefined {
    if (!this.magnitudes.has(number)) this.magnitudes.set(number, this.findMagnitude(number));
    return this.magnitudes.get(number);
  }

  private findMagnitude(number: IrValueId): Magnitude | undefined {
    const range = this.ranges.numbersOf(number);
    const most = range && !range.orNaN ? magnitudeIn(range) : Infinity;
    if (Number.isFinite(most)) return { most, apartFrom: Infinity };
    const def = this.ranges.defs.get(number);
    const lhs = def && isArithmetic(def) ? this.magnitudeOf(def.lhs) : undefined;
    const rhs = lhs && this.magnitudeOf((def as IrInstrBinary).rhs);
    return rhs && computed((def as IrInstrBinary).op === "f64.mul", lhs!, rhs);
  }
}

const magnitudeIn = ({ min, max }: IntegerRange): number => Math.max(Math.abs(min), Math.abs(max));

function computed(isProduct: boolean, left: Magnitude, right: Magnitude): Magnitude | undefined {
  const most = isProduct ? left.most * right.most : left.most + right.most;
  if (most > MOST) return undefined;
  const isRounded = most > Number.MAX_SAFE_INTEGER;
  // A factor of 0 makes both 0. A sum brings them closer to 0, and two that differ could cancel each other.
  const operands = isProduct
    ? Math.min(left.apartFrom, right.apartFrom)
    : Math.min(left.apartFrom - right.most, right.apartFrom - left.most);
  return { most, apartFrom: Math.min(operands, isRounded ? Number.MAX_SAFE_INTEGER : Infinity) };
}
