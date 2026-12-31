// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10028) Which numbers of a function only make indexes, such as `y * width + x` of three int32, whose product f64 may
 * round. An i64 answers for them, although it holds another number then: where the two differ, both are too far from 0
 * for an index, and on the same side of it.
 */
import type { IrValueId } from "../core/nodes.js";
import { Op } from "../packed/codes.js";
import type { PackedFunction } from "../packed/packed-function.js";
import type { Users } from "../packed/users.js";
import { testedConversion } from "./index-variables.js";
import type { IntegerRange } from "./integer-range.js";
import type { IntegerRanges } from "./value-ranges.js";
import { ARITHMETIC } from "./word-operations.js";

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

  /** `isIndexConversion`: 1 for the i32 that only make an index. */
  constructor(
    private readonly packed: PackedFunction,
    private readonly ranges: IntegerRanges,
    private readonly uses: Users,
    private readonly isIndexConversion: Uint8Array,
  ) {}

  has(number: IrValueId): boolean {
    let answer = this.found.get(number);
    if (answer === undefined) {
      const isComputed = ARITHMETIC.has(this.ranges.defs.operationOf(number));
      answer = isComputed && this.makesIndex(number) && this.isApart(number);
      this.found.set(number, answer);
    }
    return answer;
  }

  private makesIndex(number: IrValueId): boolean {
    const isIndex = (user: number): boolean => {
      const result = this.packed.result[user]! as IrValueId;
      const conversion = testedConversion(result, this.ranges.defs) ?? result;
      return this.isIndexConversion[conversion] === 1 || this.has(result);
    };
    return this.uses.isPassedOn[number] === 0 && this.uses.users.of(number).every(isIndex);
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
    const { defs } = this.ranges;
    const operator = defs.operationOf(number);
    if (!ARITHMETIC.has(operator)) return undefined;
    const lhs = this.magnitudeOf(defs.operandOf(number, 0));
    const rhs = lhs && this.magnitudeOf(defs.operandOf(number, 1));
    return rhs && computed(operator === Op["f64.mul"], lhs, rhs);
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
