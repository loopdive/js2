// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Whether the facts that the compiler lowers with today follow from the answers under today's decision. The
// facts speak only of the objects that they hold as structs. Of those, the flow and the answers that are asked with it
// must say the same at everything that the facts state: then `sealed-facts.ts` can ask the answers and lead to the
// same code. The facts and the answers read one flow, in part with the same helpers: that they agree says nothing of
// whether they are right, which only the run of a program shows (`run-check.mts`).
import type { Context } from "../../../src/ir/analysis/object-flow/contexts.ts";
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import type { SealedAccess, SealedFacts, SealedView } from "../../../src/ir/classes/sealed-facts.ts";
import type { SealedCall } from "../../../src/ir/classes/sealed-invocations.ts";
import { ts } from "../../../src/ts-api.ts";
import type { Answers } from "./answers.mts";
import { placeOf } from "./places.mts";
import { STATING, type StatingPart } from "./stated-facts.mts";
import { accessComparison } from "./todays-accesses.mts";
import { callComparison } from "./todays-calls.mts";
import { structsOf } from "./todays-structs.mts";

export interface FactsCheck {
  /**
   * How many statements each part of the facts makes, over all the code that they describe. Of the calls, without
   * `super(…)`: what that runs is no question to the answers, since the class names its parent.
   */
  readonly stated: Readonly<Record<StatingPart, number>>;
  /** The parts that are only counted, each with why no answer is held against it. */
  readonly notCompared: Readonly<Partial<Record<StatingPart, string>>>;
  /** Of the accesses, those at a node with no receiver that the flow can be asked for. */
  readonly withoutReceiver: number;
  /** Where the facts say of a struct what the flow, or an answer that is asked with it, does not say. */
  readonly different: readonly string[];
  /** Where the answers say more of a struct than the facts do. */
  readonly more: readonly string[];
}

/** Holds each statement of one part of a view against the answers, and gives how many there were. */
type Compare = (view: SealedView) => number;

function each<Node, Stated>(
  stated: Iterable<readonly [Node, Stated]>,
  compare: (node: Node, stated: Stated) => void,
): number {
  let count = 0;
  for (const [node, statement] of stated) {
    compare(node, statement);
    count++;
  }
  return count;
}

/** One statement for each name that the key of an access can mean. What the facts say of the key itself is not compared. */
const byName = <Stated,>(
  stated: ReadonlyMap<ts.Node, Stated>,
  accessesOf: (stated: Stated) => Iterable<SealedAccess>,
): (readonly [ts.Node, SealedAccess])[] =>
  [...stated].flatMap(([node, names]) => [...accessesOf(names)].map((access) => [node, access] as const));

const withoutSuper = (calls: SealedView["calls"]): [ts.CallExpression, SealedCall][] =>
  [...calls].filter(([{ expression }]) => expression.kind !== ts.SyntaxKind.SuperKeyword);

export function todaysFacts(known: KnownTypes, facts: SealedFacts, answers: Answers): FactsCheck {
  const different: string[] = [];
  const more: string[] = [];
  const note = (lines: string[]) => (node: ts.Node, what: string) => void lines.push(`${placeOf(node)}: ${what}`);
  const differs = note(different);
  const comparison = {
    known,
    answers,
    structs: structsOf(known, facts, answers, differs),
    differs,
    saysMore: note(more),
  };
  const { ofAccess, ofIndexed, ofKeptRead, withoutReceiver } = accessComparison(comparison);
  const { ofCall, ofConstruction, ofGeneralConstruction, ofInstanceTest } = callComparison(comparison);

  /** One entry for each part that states something: what has none here does not compile. */
  const parts: Readonly<Record<StatingPart, Compare | string>> = {
    accesses: ({ accesses }) => each(accesses, ofAccess),
    choices: ({ choices }) =>
      each(
        byName(choices, (names) => names.values()),
        ofAccess,
      ),
    indexed: ({ indexed }) =>
      each(
        byName(indexed, ({ named }) => named),
        ofIndexed,
      ),
    keptReads: ({ keptReads }) => each(keptReads, ofKeptRead),
    calls: ({ calls, accesses }) => each(withoutSuper(calls), (node, call) => ofCall(node, call, accesses)),
    mixedCalls: "the answers name the targets of a call, and not how each of them is called",
    constructions: ({ constructions }) => each(constructions, ofConstruction),
    generalConstructions: ({ generalConstructions }) => each(generalConstructions, ofGeneralConstruction),
    instanceTests: ({ instanceTests }) => each(instanceTests, ofInstanceTest),
  };

  const stated = Object.fromEntries(STATING.map((part) => [part, 0])) as Record<StatingPart, number>;
  const ofView = (view: SealedView, context: Context | undefined): void =>
    known.flow.contexts.within(context, () => {
      for (const part of STATING) {
        const compare = parts[part];
        stated[part] += typeof compare === "string" ? view[part].size : compare(view);
      }
    });
  ofView(facts, undefined);
  // A body without a context has the facts of the whole program.
  for (const [{ context }, view] of facts.bodies) if (context) ofView(view, context);
  const notCompared = Object.fromEntries(Object.entries(parts).filter(([, compare]) => typeof compare === "string"));
  return { stated, notCompared, withoutReceiver: withoutReceiver(), different, more };
}
