// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The values of branches that later passes take apart, as they can for a single use only (#9139). `a && b` becomes a
 * jump for each operand (`branch-on-operands.ts`). A comparison with an element of a typed array, which is NaN where
 * the index is outside, moves into the arms, where the element stays an integer (`fold-into-arms.ts`).
 */
import { Part } from "../packed/fixed-parts.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";

/** How a value is used, and whether it is NaN. */
const Fact = { isCompared: 1, isUsedOtherwise: 2, isNaN: 4 } as const;

/**
 * Answers for the `if`s of `packed`, by what it holds at the first question. The caller may give a value another name
 * for its later uses in between. Poisoned value reuse also replaces constants, which only makes it show more.
 */
export function branchesTakenApart(packed: PackedFunction): (branch: number) => boolean {
  let facts: Uint8Array | undefined;
  return (branch) => {
    if (packed.flagsOf(branch) & Part.isBoolean) return true;
    facts ??= factsOfValues(packed);
    const result = packed.result.at[branch]!;
    const start = packed.uses.at[branch]!;
    const arms = facts[packed.operands.at[start + 1]!]! | facts[packed.operands.at[start + 2]!]!;
    const uses = Fact.isCompared | Fact.isUsedOtherwise;
    return (arms & Fact.isNaN) !== 0 && result !== NONE && (facts[result]! & uses) === Fact.isCompared;
  };
}

function factsOfValues(packed: PackedFunction): Uint8Array {
  const facts = new Uint8Array(packed.valueRange);
  for (const { first } of packed.blocks)
    packed.forEach(first, (instr) => {
      const flags = packed.flagsOf(instr);
      const use = flags & Part.isComparison ? Fact.isCompared : Fact.isUsedOtherwise;
      packed.forEachOperand(instr, (value) => (facts[value]! |= use));
      if (flags & Part.isNaN) facts[packed.result.at[instr]!]! |= Fact.isNaN;
    });
  return facts;
}
