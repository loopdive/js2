// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10767) The facts of a library's functions (`code-facts.ts`) without their code, for a program on the library whose
// lowered form is stored.

import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import { type CodeFacts, factsOf } from "./code-facts.js";

/** JSON has no sets, and the loops are facts of their own. */
export type StoredFacts = {
  readonly [Fact in Exclude<keyof CodeFacts, "loops">]?: CodeFacts[Fact] extends ReadonlySet<number>
    ? readonly number[]
    : CodeFacts[Fact];
} & { readonly loops?: readonly StoredFacts[] };

const NOTHING = factsOf([]);

/** The facts that name functions. */
const NAMING = ["calls", "keptCalls", "functionValues"] as const;

/** `facts`, which tell a function by another number. */
const movedFacts = <F>(
  facts: F & { readonly [Fact in (typeof NAMING)[number]]?: Iterable<number> },
  move: (fn: number) => number,
) => ({ ...facts, ...Object.fromEntries(NAMING.map((fact) => [fact, Array.from(facts[fact] ?? [], move)])) });

/** The facts of `code`, without those that say nothing. `placeOf`: the number that a function it names has there. */
export function storedFacts(code: readonly NeutralInstr[], placeOf: (fn: number) => number): StoredFacts {
  const { loops, ...facts } = factsOf(code);
  const named = { ...movedFacts(facts, placeOf), loops: loops.map((loop) => storedFacts(loop, placeOf)) };
  return Object.fromEntries(
    Object.entries(named)
      .map(([fact, value]) => [fact, value instanceof Set ? [...value] : value] as const)
      .filter(([, value]) => (Array.isArray(value) ? value.length > 0 : value)),
  );
}

/** Code that nobody runs or lowers, in place of the code that `stored` tells about. */
export function codeWithFacts({ loops = [], ...stored }: StoredFacts, indexOf: (place: number) => number) {
  const told = movedFacts(stored, indexOf);
  const facts = Object.entries(NOTHING).map(([fact, none]) => {
    const value = told[fact as keyof typeof told];
    return [fact, none instanceof Set ? new Set(value as readonly number[] | undefined) : (value ?? none)];
  });
  const code: NeutralInstr[] = [{ op: "unreachable" }];
  factsOf.tell(code, { ...Object.fromEntries(facts), loops: loops.map((loop) => codeWithFacts(loop, indexOf)) });
  return code;
}
