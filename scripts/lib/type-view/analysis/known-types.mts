// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839, #8869) What a file itself shows about the types the compiler left open: a least fixpoint over the values
// that reach its names, properties, parameters and results. It starts from the types the compiler proves and trusts no
// annotation, so a binding it gives `number | string` never holds anything else. The file counts as the whole program.
import type ts from "typescript";
import { ts as api } from "../../../../src/ts-api.ts";
import { Evaluation } from "./evaluation.mts";
import { isPrimitive, type Known, NONE, only } from "./known.mts";
import { Names } from "./names.mts";
import { type Observation, typeIn } from "../observe.mts";
import { indexSource, isBinding, isFunction, type Solved } from "./source-index.mts";

export interface KnownTypes {
  expression(node: ts.Expression): Known;
  /** What a name is bound to, or what a function returns. */
  declared(node: Solved): Known;
}

/** `proven`: what the compiler proves without TypeScript's types and without annotations. */
export function knownTypes(source: ts.SourceFile, checker: ts.TypeChecker, proven: Observation): KnownTypes {
  const index = indexSource(source, checker);
  const refine = (node: ts.Node, value: Known): Known => {
    const type = typeIn(proven, node);
    if (type === undefined) return value;
    const held = type === "void" ? "undefined" : type;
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
    // What a library never calls itself is there for others to call, and `with` or `eval` can call anything.
    if ((isLibrary || index.isDynamic) && before === flow.growth.count)
      for (const fn of functions)
        if (!flow.functions.activation(fn).isReached)
          flow.outside.handOut(only(...[flow.madeAt(fn, "function")].filter((made) => made !== undefined)));
  }
  return {
    expression: (node) => evaluation.valueOf(node),
    declared: (node) => {
      if (isFunction(node)) return flow.functions.activation(node).isReached ? flow.functions.resultOf(node) : NONE;
      return isBinding(node) ? (names.declared(node) ?? NONE) : NONE;
    },
  };
}
