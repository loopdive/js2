// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9554) The types of values and results in a program: those the compiler declared, and those that its flow finds. */
import type { FoundType, FoundTypes } from "../shared/found-types.js";
import { someReturnedValue } from "../shared/function-returns.js";
import { knownClosureOf } from "../shared/known-closures.js";
import { ts } from "../ts-api.js";
import { literalType } from "./declared-value-types.js";
import { ANY, FOUND_TYPES, VOID, writtenType } from "./own-types.js";

export interface ValueTypes {
  readonly ofExpression: (node: ts.Expression) => ts.Type;
  readonly ofBinding: (declaration: ts.VariableDeclaration | ts.ParameterDeclaration) => ts.Type;
  readonly ofResult: (fn: ts.SignatureDeclaration) => ts.Type;
}

const typed = (type: FoundType | undefined): ts.Type => (type ? FOUND_TYPES[type] : ANY);

const returnsValue = (fn: ts.SignatureDeclaration): boolean => {
  const { body } = fn as ts.FunctionLikeDeclaration;
  return !!body && (!ts.isBlock(body) || someReturnedValue(body, () => true));
};

/** `flowOf` finds the types in the file of a node, `calleeOf` the function that a call calls by its name. */
export function valueTypes(
  flowOf: (node: ts.Node) => FoundTypes,
  calleeOf: (call: ts.Node) => ts.Declaration | undefined,
): ValueTypes {
  const ofResult = (fn: ts.SignatureDeclaration): ts.Type => {
    if (fn.type) return writtenType(fn.type);
    const type = flowOf(fn).ofResult(fn);
    // (#9788) An export without a result is a function. `return undefined` is a result.
    return type === "undefined" && !returnsValue(fn) ? VOID : typed(type);
  };
  const ofExpression = (node: ts.Expression): ts.Type => {
    // (#10233) The flow takes seconds in a large program: a number or `void 0` is no reason to run it. A text is one: in
    // code that never runs the flow knows nothing, and a sum of known texts would not fit the variable that takes it.
    if (ts.isVoidExpression(node)) return FOUND_TYPES.undefined;
    if (literalType(node) === FOUND_TYPES.number) return FOUND_TYPES.number;
    // Whatever the function answers, a call hands it over in the form that all of its calls share.
    const closure = knownClosureOf(node);
    if (closure) return closure.result === "number" ? FOUND_TYPES.number : ANY;
    const callee = calleeOf(node);
    // The flow may see one file only.
    const isAnswered = callee && ts.isFunctionDeclaration(callee) && !callee.getSourceFile().isDeclarationFile;
    if (isAnswered && (callee.type || callee.getSourceFile() !== node.getSourceFile())) return ofResult(callee);
    return typed(flowOf(node).ofValue(node));
  };
  return {
    ofExpression,
    ofResult,
    ofBinding(declaration) {
      if (declaration.type) return writtenType(declaration.type);
      if (ts.isIdentifier(declaration.name)) return typed(flowOf(declaration).ofDeclaration(declaration));
      // A pattern has the type of what it takes apart.
      return ts.isVariableDeclaration(declaration) && declaration.initializer
        ? ofExpression(declaration.initializer)
        : ANY;
    },
  };
}
