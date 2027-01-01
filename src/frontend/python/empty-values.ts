// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What Python's own types make out of nothing, for `default_factory=list` and `defaultdict(list)`. */
import { derived } from "./derived.js";
import type { Expression, Node } from "./syntax.js";

const LITERALS: Readonly<Record<string, (at: Node) => Expression>> = {
  list: ({ position }) => ({ kind: "list", elements: [], position }),
  tuple: ({ position }) => ({ kind: "tuple", elements: [], position }),
  dict: ({ position }) => ({ kind: "dict", entries: [], position }),
  str: ({ position }) => ({ kind: "str", value: "", position }),
  bool: ({ position }) => ({ kind: "bool", value: false, position }),
  int: ({ position }) => ({ kind: "int", value: 0, position }),
  float: ({ position }) => ({ kind: "float", value: 0, position }),
};

/** The literal for the call of Python's type `name` without arguments; undefined for one that has none. */
export const emptyLiteral = (name: string, at: Node): Expression | undefined =>
  Object.hasOwn(LITERALS, name) ? derived(at, LITERALS[name]!) : undefined;

/** The call of `callee` without arguments */
export const callWithout = (callee: Expression): Expression =>
  derived(callee, ({ position }) => ({ kind: "call", callee, args: [], keywords: [], position }));
