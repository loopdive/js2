// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10944) The types of a program where each list, tree or box of its own classes keeps what its maker puts into it. A
// second analysis tells these objects apart. It only answers what an expression or a name has, in terms of the objects of
// the first, which knows one object for each class: so each class keeps one layout and one code.
import type ts from "typescript";
import { holdersOf } from "./holders.js";
import type { Assumptions, KnownTypes } from "./known-types.js";
import { isNothing, type Known, meet, type Type } from "./known.js";
import type { AbstractObject } from "./objects.js";
import type { Solved } from "./source-index.js";

/** It follows each method for each object, so it can take that many times the calls of the first. */
const MOST_TIMES = 8;

/** `types`, and what `analyze` finds out besides where the program has such classes. */
export function withHolders(
  types: KnownTypes,
  analyze: (assumptions: Assumptions) => KnownTypes | undefined,
): KnownTypes {
  const holders = holdersOf(types);
  if (holders.size === 0) return types;
  const mostCalls = MOST_TIMES * types.flow.limit.taken;
  const apart = analyze({ holders, mostCalls });
  return apart ? combined(types, apart) : types;
}

function combined(joined: KnownTypes, apart: KnownTypes): KnownTypes {
  const { contexts } = joined.flow;
  const found = new Map<AbstractObject, AbstractObject | undefined>();
  const find = (object: AbstractObject): AbstractObject | undefined => {
    const { at, role, context } = object.origin;
    if (apart.flow.receivers!.has(object)) {
      const maker = joinedFor(apart.flow.functions.makerOf(object)!);
      return maker && joined.flow.madeWith(maker, "instance");
    }
    const around = contexts.like(context);
    if (role === undefined || around === "none") return undefined;
    return contexts.within(around, () => joined.flow.madeAt(at, role));
  };
  const joinedFor = (object: AbstractObject): AbstractObject | undefined => {
    if (!found.has(object)) found.set(object, find(object));
    return found.get(object);
  };
  /**
   * `known`, without what `ask` rules out in the other analysis. That one is asked about all runs of the code: one call can
   * run what methods of several receivers made, which have a context for each receiver there and none for the call.
   */
  const narrowed = (known: Known, ask: () => Known): Known => {
    const value = apart.flow.contexts.within(undefined, ask);
    const types = [...value.types].map((type) => (typeof type === "string" ? type : joinedFor(type)));
    const isKnown = (type: Type | undefined): type is Type => type !== undefined;
    if (!types.every(isKnown)) return known;
    const both = meet(known, { types: new Set(types), open: value.open });
    return isNothing(both) ? known : both;
  };
  return {
    ...joined,
    expression: (node: ts.Expression) => narrowed(joined.expression(node), () => apart.expression(node)),
    declared: (node: Solved) => narrowed(joined.declared(node), () => apart.declared(node)),
  };
}
