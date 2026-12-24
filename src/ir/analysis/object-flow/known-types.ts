// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839, #8869) What a file itself shows about the types the compiler left open: a least fixpoint over the values
// that reach its names, properties, parameters and results. It starts from the types the compiler proves and trusts no
// annotation, so a binding it gives `number | string` never holds anything else. The file counts as the whole program.
import { ts } from "../../../ts-api.js";
import { Evaluation } from "./evaluation.js";
import { isPrimitive, join, type Known, NONE, only, plain } from "./known.js";
import { Names } from "./names.js";
import type { ProgramFlow } from "./program-flow.js";
import { type FunctionNode, indexSource, isBinding, isFunction, type Solved } from "./source-index.js";

/** The compiler holds the value as such a type for a reason of its own where the file shows another one. */
export const contradicts = (type: string, { types, open }: Known): boolean =>
  !open && types.size > 0 && isPrimitive(type) && !types.has(type) && !(type === "number" && types.has("int32"));

/** What the flow of a file's values is taken from. */
interface Assumptions {
  /** The type that the compiler proves for a node without TypeScript's types and without annotations. */
  readonly proven?: (node: ts.Node) => string | undefined;
  /** Only what the file exports can be called from outside. Otherwise its functions that nothing calls can be too. */
  readonly isWholeProgram?: boolean;
}

export interface KnownTypes {
  readonly flow: ProgramFlow;
  /** Code can reach a name, or run a function, that the file does not spell out there. */
  readonly isDynamic: boolean;
  /** Every function with a body. */
  readonly functions: readonly FunctionNode[];
  expression(node: ts.Expression): Known;
  /** The same, with an int32 told from other numbers. */
  exact(node: ts.Expression): Known;
  /** What a name is bound to, or what a function returns. */
  declared(node: Solved): Known;
}

export function knownTypes(
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  { proven, isWholeProgram = false }: Assumptions = {},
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
  const evaluation = new Evaluation(
    source,
    checker,
    refine,
    (flow) => new Names(flow, checker, index, refine),
    isWholeProgram,
  );
  const { flow, names } = evaluation;
  const functions = index.nodes.filter(isFunction);
  const isLibrary = !isWholeProgram && ts.isExternalModule(source) && index.hasExports;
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
      const made = only(...flow.allMadeAt(fn, "function"));
      // `with` or `eval` can call anything, and what a library never calls itself is there for others to call.
      if (index.isDynamic) flow.outside.handOutLoose(made);
      else if (isLibrary && flow.functions.reached(fn).length === 0) flow.outside.handOut(made);
    }
  }
  return {
    flow,
    isDynamic: index.isDynamic,
    functions,
    expression: (node) => plain(evaluation.valueOf(node)),
    exact: (node) => evaluation.valueOf(node),
    declared: (node) => {
      if (!isFunction(node)) return isBinding(node) ? plain(names.declared(node)) : NONE;
      const results = flow.functions
        .reached(node)
        .map(({ copy }) => flow.within(copy, () => flow.functions.resultOf(node)));
      return plain(join(...results));
    },
  };
}
