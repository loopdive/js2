// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9562) The integers a number vector holds: an element of one may be the index into another (`counts[keys[i]]++`). */
import type { TypeOracle } from "../../checker/oracle.js";
import { skipOuterExpressions, storedValue } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { bitwiseRange } from "../analysis/index-bounds/values.js";
import { type IntegerRange, unionRange } from "../analysis/integer-range.js";
import { staticIntegerRange } from "../analysis/static-numeric-range.js";
import type { VectorGroups } from "./number-vector-elements.js";
import { someVectorUse, type VectorGroup } from "./vector-uses.js";
import type { VectorIndexProof } from "./vector-index-proof.js";

export interface StoringVectors
  extends Pick<VectorGroups, "groupOf" | "bodyOf" | "sharedWith">, Pick<VectorIndexProof, "isNatural"> {
  readonly oracle: TypeOracle;
}

interface StoredValue {
  readonly value: ts.Expression;
  /** The vector that a store or a method puts the value into. A literal has it from the start. */
  readonly vector?: ts.Expression;
}

/** The range of everything the program stores into the vectors of a group, if it has one. It says nothing of holes. */
export function elementRanges(program: StoringVectors): (group: VectorGroup) => IntegerRange | undefined {
  const { oracle, isNatural } = program;
  const known = new Map<VectorGroup, readonly StoredValue[] | undefined>();
  const rangeOf = ({ value, vector }: StoredValue): IntegerRange | undefined => {
    const range = staticIntegerRange({ oracle }, value);
    const node = skipOuterExpressions(value);
    if (range || !ts.isBinaryExpression(node)) return range;
    if (node.operatorToken.kind !== ts.SyntaxKind.PercentToken) return bitwiseRange(node);
    const divisor = staticIntegerRange({ oracle }, node.right);
    const isPositive = divisor !== undefined && divisor.min > 0;
    return isPositive && vector && isNatural(node.left, vector) ? { min: 0, max: divisor.max - 1 } : undefined;
  };
  return (group) => {
    if (!known.has(group)) known.set(group, storedInto(group, program));
    const [first, ...others] = known.get(group) ?? [];
    return others.reduce(
      (range, stored) => {
        const other = range && rangeOf(stored);
        return other && unionRange(range!, other);
      },
      first && rangeOf(first),
    );
  };
}

/** The values stored into the vectors of the group, unless one is not an expression of the program. */
function storedInto(
  group: VectorGroup,
  { groupOf, bodyOf, sharedWith }: StoringVectors,
): readonly StoredValue[] | undefined {
  const stored: StoredValue[] = [];
  const groups = new Set([group]);
  for (const each of groups) {
    for (const other of sharedWith(each)) groups.add(other);
    const storesOther = someVectorUse(groupOf, (used) => used === each, bodyOf(each), {
      store: (element) => {
        const value = storedValue(element);
        if (value) stored.push({ value, vector: element.expression });
        return value === undefined;
      },
      literal: ({ elements }) => {
        stored.push(...elements.map((value) => ({ value })));
        return false;
      },
      call: ({ call, receiver, method }) => {
        const values = call.arguments.filter((_, index) => method.arguments[index] === "stored");
        stored.push(...values.map((value) => ({ value, vector: receiver })));
        return method.result === "vector" && groupOf(call) === each;
      },
    });
    if (storesOther) return undefined;
  }
  return stored;
}
