// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8813) The calls that pass no receiver (§13.3.6.1 EvaluateCall): by a bare name (`f()`), or at once
 * (`(function () { … })()`). OrdinaryCallBindThis (§10.2.1.2) binds `this` to the global object there in sloppy code,
 * and to `undefined` in strict code.
 */
import { readsAmbientThisGlobal } from "../../shared/body-references-own-this.js";
import {
  hasDynamicScope,
  identifierValueSymbol,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { ownSources, programParts } from "../realm-library/program-parts.js";

/** A part of the program (`programParts`) and the declarations some call in it names. */
export interface CallsByName {
  readonly part: readonly ts.SourceFile[];
  readonly calledByName: ReadonlySet<ts.Node>;
}

/** The calls by name of each part of the program, its own code first. A Script's certified dynamic sources share its bindings. */
export function programCallsByName(
  checker: ts.TypeChecker,
  startupSources: readonly ts.SourceFile[],
  sourceFiles: readonly ts.SourceFile[],
): readonly [CallsByName, ...CallsByName[]] {
  const [own, ...libraries] = programParts(startupSources);
  const callsOf = (part: readonly ts.SourceFile[], callers = part): CallsByName => ({
    part,
    calledByName: declarationsCalledByName(checker, callers),
  });
  return [
    callsOf(own, own.every(ts.isExternalModule) ? own : ownSources(sourceFiles)),
    ...libraries.map((library) => callsOf(library)),
  ];
}

/** The declarations of the bindings that some call in `files` calls by name; an import's are its target's. */
function declarationsCalledByName(checker: ts.TypeChecker, files: readonly ts.SourceFile[]): ReadonlySet<ts.Node> {
  const called = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    const callee = ts.isCallExpression(node) && skipOuterExpressions(node.expression);
    if (callee && ts.isIdentifier(callee))
      for (const declaration of bindingDeclarations(checker, callee)) called.add(declaration);
    ts.forEachChild(node, visit);
  };
  files.forEach(visit);
  return called;
}

function bindingDeclarations(checker: ts.TypeChecker, name: ts.Identifier): readonly ts.Node[] {
  const symbol = identifierValueSymbol(checker, name);
  const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return target?.declarations ?? [];
}

/** Whether a call without a receiver reaches `fn`: at once, by its own name, or by a variable it is stored into. */
export function isCalledWithoutReceiver(
  checker: ts.TypeChecker,
  calledByName: ReadonlySet<ts.Node>,
  fn: ts.Node,
): boolean {
  if (calledByName.has(fn)) return true;
  if (!ts.isFunctionExpression(fn)) return false;
  const value = outermostParenthesized(fn);
  const { parent } = value;
  if (ts.isCallExpression(parent)) return parent.expression === value;
  if (ts.isVariableDeclaration(parent)) return calledByName.has(parent);
  return (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    parent.right === value &&
    ts.isIdentifier(parent.left) &&
    bindingDeclarations(checker, parent.left).some((declaration) => calledByName.has(declaration))
  );
}

/**
 * Whether `this` in the module declaration `fn`, which has no function value, is `undefined` whoever calls it: only
 * direct calls reach it, and its code is strict. A direct eval's text would read a binding of `this`, which it has not.
 */
export function hasUndefinedReceiver(fn: ts.Node, strict: boolean): boolean {
  return (
    strict &&
    ts.isFunctionDeclaration(fn) &&
    ts.isSourceFile(fn.parent) &&
    ts.isExternalModule(fn.parent) &&
    readsAmbientThisGlobal(fn) &&
    !hasDynamicScope(fn)
  );
}

/** {@link hasUndefinedReceiver} in a program that has `functionObjects`: of a function that is none of the `values`. */
export function undefinedReceivers(
  functionObjects: boolean,
  values: readonly ts.Node[],
  isStrict: (code: ts.Node) => boolean,
): (code: ts.Node) => boolean {
  const homes = new Set(values);
  return (code) => functionObjects && !homes.has(code) && hasUndefinedReceiver(code, isStrict(code));
}
