// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which conversions of a number to an i32 only make an index (#8964): each user either tests that the i32 is below a
 * length, or runs only where such a test holds. What the conversion answers for a number outside is never seen.
 */
import { directUses, type IrFunction, type IrInstrBinary, type IrValueId } from "../core/nodes.js";
import { Kind, Op } from "../packed/codes.js";
import { type DefinitionOf, type Definitions, definitionsIn } from "../packed/definitions.js";
import { readingOf, usersIn } from "../packed/reading.js";
import type { Users } from "../packed/users.js";
import { IndexUses } from "./index-uses.js";
import { testedConversion } from "./index-variables.js";
import { decidedComparisons } from "./slot-tests.js";

/** An i32 that is never negative, or a constant of either size. */
export interface TestedLength {
  readonly value: IrValueId;
  readonly constant?: number;
}

/** `length` of the test `index < length`, which reads the index without its sign. */
export function testedLength({ op, rhs }: IrInstrBinary, defs: DefinitionOf): TestedLength | undefined {
  const bound = defs.get(rhs);
  // (#10028) What a vector has is below 2^31.
  if (op === "i32.lt_u" && bound?.kind === "vec.len") return { value: rhs };
  if ((op !== "i32.lt_u" && op !== "i64.lt_u") || bound?.kind !== "const" || !("value" in bound.value))
    return undefined;
  const constant = Number(bound.value.value);
  return constant > 0 ? { value: rhs, constant } : undefined;
}

/** The same for the instruction that answers `value`. */
function lengthTestedBy(value: IrValueId, defs: Definitions): TestedLength | undefined {
  const def = defs.get(value);
  return def?.kind === "binary" ? testedLength(def, defs) : undefined;
}

export interface IndexTest {
  readonly number: IrValueId;
  readonly length: TestedLength;
}

/**
 * The number that `value` tells to be an index below `length`. A number that may be a fraction or NaN is asked to be an
 * integer first: `trunc(x) == x && i32(x) < length`, an `if` whose branch may do more than that, or
 * `f64(i32(x)) == x & i32(x) < length`.
 */
export function indexTestOf(value: IrValueId, defs: Definitions): IndexTest | undefined {
  const kind = defs.kindOf(value);
  if (defs.operationOf(value) === Op["i32.and"]) {
    const [conversion, test] = [testedConversion(defs.operandOf(value, 0), defs), defs.operandOf(value, 1)];
    const below = conversion === undefined ? undefined : indexTestOf(test, defs);
    return below?.number === (conversion && defs.operandOf(conversion, 0)) ? below : undefined;
  }
  if (kind === Kind.binary) {
    const length = lengthTestedBy(value, defs);
    if (!length) return undefined;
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

/** (#10028) What the function computes for such tests: their answers, what these compare, and the length. */
export function valuesOfIndexTests(fn: IrFunction): ReadonlySet<IrValueId> {
  const found = new Set<IrValueId>();
  // Even the nested test in indexTestOf must contain this conversion.
  if (!readingOf(fn).does(Op["i32.trunc_sat_f64_s"])) return found;
  const defs = definitionsIn(fn);
  for (const answer of defs.order as Iterable<IrValueId>) {
    const test = indexTestOf(answer, defs);
    if (!test) continue;
    const add = (value: IrValueId): void => {
      if (value === test.number || found.has(value)) return;
      found.add(value);
      if (value !== test.length.value) directUses(defs.get(value)!).forEach(add);
    };
    add(answer);
  }
  return found;
}

/** 1 for the i32 of each such conversion. */
export const indexConversionsOf = (fn: IrFunction, defs: Definitions): Uint8Array =>
  new UsesBelowLength(fn, defs).among(
    [...(defs.order as Iterable<IrValueId>)].filter((value) => defs.operationOf(value) === Op["i32.trunc_sat_f64_s"]),
  );

class UsesBelowLength extends IndexUses {
  private readonly uses: Users;

  constructor(
    fn: IrFunction,
    private readonly defs: Definitions,
  ) {
    super(readingOf(fn), defs.range);
    this.uses = usersIn(fn);
  }

  /** The i32 that are below a length where `condition` holds. */
  protected knownWhere(condition: IrValueId): readonly IrValueId[] {
    return decidedComparisons(condition, true, this.defs).flatMap(([comparison, holds]) =>
      holds && testedLength(comparison, this.defs) !== undefined ? [comparison.lhs] : [],
    );
  }

  /** (#10748) `f64(i32(x)) == x` does not hold for a number outside of int32 either, whatever the conversion answers. */
  protected isPartOfTest(user: number, conversion: IrValueId): boolean {
    const { defs, packed, uses } = this;
    const result = packed.result[user]! as IrValueId;
    if (lengthTestedBy(result, defs) !== undefined) return true;
    if (defs.operationOf(result) !== Op["f64.convert_i32_s"] || uses.isPassedOn[result]) return false;
    return uses.users
      .of(result)
      .every((test) => testedConversion(packed.result[test]! as IrValueId, defs) === conversion);
  }
}
