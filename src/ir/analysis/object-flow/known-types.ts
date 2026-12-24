// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839, #8869) What a file itself shows about the types the compiler left open: a least fixpoint over the values
// that reach its names, properties, parameters and results. It starts from the types the compiler proves and trusts no
// annotation, so a binding it gives `number | string` never holds anything else. The file counts as the whole program.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { Evaluation } from "./evaluation.js";
import { isPrimitive, type Known, NONE, only } from "./known.js";
import { Names } from "./names.js";
import { indexSource, isBinding, isFunction, type Solved } from "./source-index.js";

interface KnownTypes {
  expression(node: ts.Expression): Known;
  /** What a name is bound to, or what a function returns. */
  declared(node: Solved): Known;
}

/** The compiler holds the value as such a type for a reason of its own where the file shows another one. */
export const contradicts = (type: string, { types, open }: Known): boolean =>
  !open && types.size > 0 && isPrimitive(type) && !types.has(type);

/** `proven`: the type that something else proves for a node, without TypeScript's types and without annotations. */
export function knownTypes(
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  proven?: (node: ts.Node) => string | undefined,
): KnownTypes {
  const index = indexSource(source, checker);
  const refine = (node: ts.Node, value: Known): Known => {
    const type = proven?.(node);
    if (type === undefined) return value;
    const held = type === "void" ? "undefined" : type;
    if (contradicts(held, value)) return value;
    if (isPrimitive(held)) return only(held);
    return value.open ? { types: new Set([...value.types, held]) } : value;
  };
  const evaluation = new Evaluation(source, checker, refine, (flow) => new Names(flow, checker, index, refine));
  const { flow, names } = evaluation;
  const functions = index.nodes.filter(isFunction);
  const isLibrary = api.isExternalModule(source) && index.hasExports;
  const settle = (): void => {
    for (let before = -1; before !== flow.growth.count; ) {
      before = flow.growth.count;
      evaluation.round(functions);
    }
  };
  for (let before = -1; before !== flow.growth.count; ) {
    settle();
    before = flow.growth.count;
    flow.outside.callFromOutside();
    if (before !== flow.growth.count) continue;
    for (const fn of functions) {
      const object = flow.madeAt(fn, "function");
      if (!object) continue;
      // `with` or `eval` can call anything, and what a library never calls itself is there for others to call.
      if (index.isDynamic) flow.outside.handOutLoose(only(object));
      else if (isLibrary && !flow.functions.activation(fn).isReached) flow.outside.handOut(only(object));
    }
  }
  return {
    expression: (node) => evaluation.valueOf(node),
    declared: (node) => {
      if (isFunction(node)) return flow.functions.activation(node).isReached ? flow.functions.resultOf(node) : NONE;
      return isBinding(node) ? (names.declared(node) ?? NONE) : NONE;
    },
  };
}
