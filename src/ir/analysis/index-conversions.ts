// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which conversions of a number to an i32 only make an index (#8964): each user either tests that the i32 is below a
 * constant length, or runs only where such a test holds. What the conversion answers for a number outside is never seen.
 */
import type { IrFunction, IrInstrBinary, IrValueId } from "../core/nodes.js";
import { Kind, Op } from "../packed/codes.js";
import type { Definitions } from "../packed/definitions.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { readingOf } from "../packed/reading.js";
import { IndexUses } from "./index-uses.js";
import { decidedComparisons, type DefinitionOf } from "./slot-tests.js";

/** `length` of the test `index < length`, which reads the index without its sign. */
export function testedLength({ op, rhs }: IrInstrBinary, defs: DefinitionOf): number | undefined {
  const bound = defs.get(rhs);
  if ((op !== "i32.lt_u" && op !== "i64.lt_u") || bound?.kind !== "const" || !("value" in bound.value))
    return undefined;
  const length = Number(bound.value.value);
  return length > 0 ? length : undefined;
}

/** The same for the instruction that answers `value`. */
function lengthTestedBy(value: IrValueId, defs: Definitions): number | undefined {
  const def = defs.get(value);
  return def?.kind === "binary" ? testedLength(def, defs) : undefined;
}

export interface IndexTest {
  readonly number: IrValueId;
  readonly length: number;
}

/**
 * The number that `value` tells to be an index below `length`. A number that may be a fraction or NaN is asked to be an
 * integer first: `trunc(x) == x && i32(x) < length`. Only the access of an element asks so, and its test does nothing else.
 */
export function indexTestOf(value: IrValueId, defs: Definitions): IndexTest | undefined {
  const kind = defs.kindOf(value);
  if (kind === Kind.binary) {
    const length = lengthTestedBy(value, defs);
    if (length === undefined) return undefined;
    const number = defs.operandUnder(Op["i32.trunc_sat_f64_s"], defs.operandOf(value, 0));
    return number === undefined ? undefined : { number, length };
  }
  if (kind !== Kind.if) return undefined;
  const [isInteger, isBelow] = [defs.operandOf(value, 0), defs.operandOf(value, 1)];
  if (isInteger !== defs.operandOf(value, 2) || defs.operationOf(isInteger) !== Op["f64.eq"]) return undefined;
  const test = indexTestOf(isBelow, defs);
  if (!test || defs.operandOf(isInteger, 1) !== test.number) return undefined;
  return defs.operandUnder(Op["f64.trunc"], defs.operandOf(isInteger, 0)) === test.number ? test : undefined;
}

/** 1 for the i32 of each such conversion. */
export const indexConversionsOf = (fn: IrFunction, defs: Definitions): Uint8Array =>
  new UsesBelowLength(readingOf(fn), defs).among(
    [...(defs.order as Iterable<IrValueId>)].filter((value) => defs.operationOf(value) === Op["i32.trunc_sat_f64_s"]),
  );

class UsesBelowLength extends IndexUses {
  constructor(
    packed: PackedFunction,
    private readonly defs: Definitions,
  ) {
    super(packed, defs.range);
  }

  /** The i32 that are below a length where `condition` holds. */
  protected knownWhere(condition: IrValueId): readonly IrValueId[] {
    return decidedComparisons(condition, true, this.defs).flatMap(([comparison, holds]) =>
      holds && testedLength(comparison, this.defs) !== undefined ? [comparison.lhs] : [],
    );
  }

  protected isPartOfTest(user: number): boolean {
    return lengthTestedBy(this.packed.result[user]! as IrValueId, this.defs) !== undefined;
  }
}
