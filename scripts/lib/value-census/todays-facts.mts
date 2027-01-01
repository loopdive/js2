// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Whether the facts that the compiler lowers with today are what the answers imply under today's decision:
// which objects are structs, and which functions have a body for direct calls. Each part of the facts is derived anew
// from the flow's values and the answers to them, and held against the facts both ways (`both-ways.mts`): then
// `sealed-facts.ts` can ask the answers and lead to the same code. What no answer is held against is listed with its
// reason (`stated-facts.mts`). The facts and the answers read one flow, in part with the same helpers: that they agree
// says nothing of whether they are right, which only the run of a program shows (`run-check.mts`).
import type { Context } from "../../../src/ir/analysis/object-flow/contexts.ts";
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import type { SealedFacts, SealedView } from "../../../src/ir/classes/sealed-facts.ts";
import { type Places, placesIn } from "../../../src/ir/classes/sealed-places.ts";
import type { Answers } from "./answers.mts";
import type { Differs } from "./both-ways.mts";
import { placeOf } from "./places.mts";
import { statingIn } from "./stated-facts.mts";
import { accessComparison } from "./todays-accesses.mts";
import { arrayComparison } from "./todays-arrays.mts";
import { ofBodies } from "./todays-bodies.mts";
import { callComparison } from "./todays-calls.mts";
import { constructionComparison } from "./todays-constructions.mts";
import { type Comparison, ofPrototypes, structsOf } from "./todays-structs.mts";

export interface FactsCheck {
  /** How many statements each part of the facts makes, over all the code that they describe. */
  readonly stated: Readonly<Record<string, number>>;
  /** Where the facts state what the answers do not imply, or the answers imply what the facts do not state. */
  readonly different: readonly string[];
  /** Where the answers say more of a struct than the facts do. */
  readonly more: readonly string[];
}

/** `answers`: asked with today's structs for what an array can hold a reference to (`todaysStruct`). */
export function todaysFacts(known: KnownTypes, facts: SealedFacts, answers: Answers): FactsCheck {
  const different = new Set<string>();
  const more = new Set<string>();
  const note =
    (lines: Set<string>): Differs =>
    (node, what) =>
      void lines.add(`${placeOf(node)}: ${what}`);
  const differs = note(different);
  const structs = structsOf(known, facts, answers, differs);
  const comparison: Comparison = { known, answers, structs, differs, saysMore: note(more) };
  const program = placesIn(...known.sources);
  const accesses = accessComparison(comparison, program);
  const parts: readonly ((view: SealedView, places: Places) => void)[] = [
    accesses.ofAccesses,
    accesses.ofKeptReads,
    callComparison(comparison, accesses),
    constructionComparison(comparison),
    arrayComparison(comparison),
  ];

  const stated: Record<string, number> = {};
  const ofView = (view: SealedView, context: Context | undefined, places: Places): void =>
    known.flow.contexts.within(context, () => {
      for (const [part, { size }] of statingIn(view)) stated[part] = (stated[part] ?? 0) + size;
      for (const compare of parts) compare(view, places);
    });
  ofView(facts, undefined, program);
  // A body without a context has the facts of the whole program, which `ofBodies` holds it to.
  for (const [{ context, fn }, view] of facts.bodies) if (context) ofView(view, context, placesIn(fn));
  ofPrototypes(comparison, facts.constructors);
  ofBodies(facts, differs);
  return { stated, different: [...different], more: [...more] };
}
