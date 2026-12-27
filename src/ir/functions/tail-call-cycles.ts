// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9799) Strict functions that call each other in tail position take one frame, however long that goes on (§15.10). A
 * function can give up its frame only to one that gives its result in the same form: a number that comes back as a
 * dynamic value has to be unpacked. So functions in a cycle of tail calls keep their proven results only where all of
 * them have the same type.
 *
 * Outside of a cycle, the frames that stay are as many as there are functions, and the proven types are worth more.
 * `classes/sealed-results.ts` has the rule for the members of sealed classes, whose calls it knows itself.
 */
import { strongComponents } from "../../shared/contracts/strong-components.js";
import type { ProvenType } from "../../shared/proven-types.js";
import { ts } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { objectsOf } from "../analysis/object-flow/known.js";
import { tailCallsOf } from "../../shared/function-returns.js";

/** Functions that give their results in one form, since a call can reach each of them. */
export interface TypedResults {
  readonly functions: ReadonlySet<ts.Node>;
  readonly type: ProvenType;
}

/** The functions that have to give dynamic values, those of `results` among them. */
export function mixedTailCalls(results: readonly TypedResults[], types: KnownTypes): ReadonlySet<ts.Node> {
  const resultOf = new Map(results.flatMap((result) => [...result.functions].map((fn) => [fn, result] as const)));
  const cycles = strongComponents<ts.Node>(resultOf.keys(), (fn) => calledLast(fn, types));
  const cycleOf = new Map(cycles.flatMap((cycle) => cycle.map((fn) => [fn, cycle] as const)));
  const formOf = (fn: ts.Node): string | undefined => {
    const type = resultOf.get(fn)?.type;
    return typeof type === "object" ? type.typedArray : type;
  };
  const mixed = new Set(cycles.filter((cycle) => new Set(cycle.map(formOf)).size > 1).flat());
  // Visits what it adds, too: a function that loses its form takes it from those that one call can reach as well.
  for (const fn of mixed)
    for (const other of [...cycleOf.get(fn)!, ...(resultOf.get(fn)?.functions ?? [])]) mixed.add(other);
  return mixed;
}

/** The functions of the program that `fn` can end in a call of. */
const calledLast = (fn: ts.Node, types: KnownTypes): readonly ts.Node[] =>
  tailCallsOf(fn as ts.FunctionLikeDeclaration, types.flow.isStrict(fn)).flatMap((call) =>
    objectsOf(types.expression(ts.isCallExpression(call) ? call.expression : call.tag)).flatMap(({ origin }) =>
      typeof origin.at !== "string" && ts.isFunctionLike(origin.at) ? [origin.at] : [],
    ),
  );
