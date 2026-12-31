// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9562) The integers a number vector holds: an element of one may be the index into another (`counts[keys[i]]++`). */
import type { TypeOracle } from "../../checker/oracle.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { rangeByLiterals } from "../analysis/index-bounds/values.js";
import { type IntegerRange, unionRange } from "../analysis/integer-range.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import { staticIntegerRange, type StaticIntegerRangeContext } from "../analysis/static-numeric-range.js";
import { remembered } from "./remembered-answers.js";
import type { VectorIndexProof } from "./vector-index-proof.js";
import { iteratedAs } from "./vector-iteration.js";
import type { StoredValue, VectorGroup } from "./vector-uses.js";

export interface ElementRangeProgram extends Pick<VectorIndexProof, "isNatural"> {
  readonly oracle: TypeOracle;
  readonly ranges: StaticIntegerRangeContext;
  readonly solved: FixpointQuestions;
  readonly groupOf: (expression: ts.Expression) => VectorGroup | undefined;
  /** The groups of all functions that hold the vectors of `group`. */
  readonly groupsAround: (group: VectorGroup) => Iterable<VectorGroup>;
  readonly storedValues: (group: VectorGroup) => readonly StoredValue[];
  /** A method makes a vector of the group out of others. */
  readonly takesFromOthers: (group: VectorGroup) => boolean;
  readonly isVector: (expression: ts.Expression) => boolean;
  readonly isGapless: (vector: ts.Expression) => boolean;
  readonly hasElement: (element: ts.ElementAccessExpression) => boolean;
}

/** The range that holds if every one of `dividends`, whose remainders are stored, is a natural number. */
interface StoredRange {
  readonly range: IntegerRange;
  readonly dividends: readonly Required<StoredValue>[];
}

/**
 * The range of `read` if that is an element of a vector, or the name a loop over one gives each. The proofs of two such
 * reads may rest on each other, or many on one, so the fixpoint answers each question once.
 */
export function elementRanges(program: ElementRangeProgram): (read: ts.Expression) => IntegerRange | undefined {
  const { oracle, ranges, solved, groupOf, groupsAround, storedValues, takesFromOthers } = program;
  const { isNatural, isVector, isGapless, hasElement } = program;

  // Groups that hold the same vectors share what is stored, and so the questions about it.
  const storedRange = remembered(({ value, vector }: StoredValue): StoredRange | undefined => {
    const range = value && staticIntegerRange(ranges, value);
    if (range) return { range, dividends: [] };
    const node = value && skipOuterExpressions(value);
    if (!node || !ts.isBinaryExpression(node)) return undefined;
    if (node.operatorToken.kind !== ts.SyntaxKind.PercentToken) {
      const bits = rangeByLiterals(node);
      return bits && { range: bits, dividends: [] };
    }
    const divisor = staticIntegerRange(ranges, node.right);
    if (!vector || !divisor || divisor.min <= 0) return undefined;
    return { range: { min: 0, max: divisor.max - 1 }, dividends: [{ value: node.left, vector }] };
  });
  const rangeIn = remembered((group: VectorGroup): StoredRange | undefined => {
    const groups = [...groupsAround(group)];
    if (groups.some(takesFromOthers)) return undefined;
    const [first, ...others] = groups.flatMap(storedValues).map(storedRange);
    let all = first;
    for (const other of others) {
      if (!all || !other) return undefined;
      all = { range: unionRange(all.range, other.range), dividends: [...all.dividends, ...other.dividends] };
    }
    return all;
  });

  const isNoNatural = solved(({ value, vector }: Required<StoredValue>): boolean => !isNatural(value, vector));
  const isOutside = solved((read: ts.Expression): boolean => {
    const vector = vectorRead(read)!;
    if (!isVector(vector) || !isGapless(vector)) return true;
    return (
      (ts.isElementAccessExpression(read) && !hasElement(read)) ||
      rangeIn(groupOf(vector)!)!.dividends.some(isNoNatural)
    );
  });
  const vectorRead = (read: ts.Expression): ts.Expression | undefined =>
    ts.isElementAccessExpression(read) ? read.expression : iteratedAs(read, oracle);
  return (read) => {
    const vector = vectorRead(read);
    const group = vector && groupOf(vector);
    const stored = group && rangeIn(group);
    return stored && !isOutside(read) ? stored.range : undefined;
  };
}
