// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9173) The closures whose every call the source spells as `f(…)`, though `f` is a variable, a parameter or another
 * value: the object flow follows the function to each place that calls it. Such a call needs no dispatcher, no `this` and
 * no argument count, and hands numbers over as numbers.
 *
 * The closures one call can reach share their calls' form, so they are decided together, with everything else those
 * calls' other callees are called by.
 */
import { forEachOwnScopeUse } from "../../shared/body-references-own-this.js";
import type { KnownClosure } from "../../shared/known-closures.js";
import { forEachChild, ts } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isNumber, objectsOf, onlyHolds } from "../analysis/object-flow/known.js";
import { type FunctionLocalDeclaration, isFunctionLocalDeclaration } from "./function-declaration-values.js";
import { takesConstantType } from "./number-parameters.js";
import { type IrClosureSignature, irDynamic, irVal, type IrType } from "../core/types.js";

/** (#9987) A function that is made as a value where it stands or at the entry of the function around it. */
type Closure = ts.ArrowFunction | ts.FunctionExpression | FunctionLocalDeclaration;

export interface KnownClosureGroup {
  readonly closures: ReadonlySet<Closure>;
  readonly calls: ReadonlySet<ts.CallExpression>;
  readonly form: KnownClosure;
}

export function knownClosures(source: ts.SourceFile, types: KnownTypes): readonly KnownClosureGroup[] {
  const plain = plainClosures(source);
  const seen = new Set<Closure>();
  const groups: KnownClosureGroup[] = [];
  for (const first of plain) {
    if (seen.has(first)) continue;
    const { closures, calls, isKnown } = reachedWith(first, plain, types);
    closures.forEach((each) => seen.add(each));
    if (isKnown) groups.push({ closures, calls, form: formOf(first, [...closures], types) });
  }
  return groups;
}

/** `first`, the closures its calls can reach as well, and so on; `isKnown` if those calls reach nothing else. */
function reachedWith(first: Closure, plain: ReadonlySet<ts.Node | string>, types: KnownTypes) {
  const closures = new Set([first]);
  const calls = new Set<ts.CallExpression>();
  let isKnown = true;
  for (const closure of closures) {
    const callers = types.flow.functions.callersOf(closure);
    if (callers.size === 0) isKnown = false;
    for (const at of callers) {
      if (!isPlainCall(at)) {
        isKnown = false;
        continue;
      }
      if (at.arguments.length !== closure.parameters.length) isKnown = false;
      if (calls.has(at)) continue;
      calls.add(at);
      const callee = types.expression(at.expression);
      const callees = objectsOf(callee).flatMap(({ origin }) => (plain.has(origin.at) ? [origin.at as Closure] : []));
      if (callee.open || callees.length !== callee.types.size) isKnown = false;
      callees.forEach((each) => closures.add(each));
    }
  }
  return { closures, calls, isKnown };
}

function formOf(first: Closure, closures: readonly Closure[], types: KnownTypes): KnownClosure {
  const typeOf = (isTyped: (closure: Closure) => boolean) => (closures.every(isTyped) ? "number" : "any");
  const isNumeric = (declaration: ts.ParameterDeclaration | Closure): boolean =>
    onlyHolds(types.declared(declaration), isNumber);
  const takesNumber = (parameter: ts.ParameterDeclaration): boolean =>
    takesConstantType(parameter) && isNumeric(parameter);
  return {
    parameters: first.parameters.map((_, index) => typeOf((each) => takesNumber(each.parameters[index]!))),
    result: typeOf(isNumeric),
  };
}

const isPlainCall = (at: ts.Node): at is ts.CallExpression =>
  ts.isCallExpression(at) &&
  !ts.isOptionalChain(at) &&
  at.expression.kind !== ts.SyntaxKind.SuperKeyword &&
  !at.arguments.some(ts.isSpreadElement);

/** The closures that take their parameters as they come, run to their end, and do not look at how they were called. */
function plainClosures(source: ts.SourceFile): ReadonlySet<Closure> {
  const found = new Set<Closure>();
  const visit = (node: ts.Node): void => {
    if (isClosure(node) && isPlain(node)) found.add(node);
    forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const isClosure = (node: ts.Node): node is Closure =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node) || isFunctionLocalDeclaration(node);

const isPlain = ({ kind, name, asteriskToken, modifiers, type, parameters, body }: Closure): boolean =>
  // An expression's own name is a binding that its calls would have to pass on.
  (kind === ts.SyntaxKind.FunctionDeclaration || !name) &&
  !asteriskToken &&
  !modifiers?.length &&
  !type &&
  parameters.every(
    ({ name, initializer, dotDotDotToken, questionToken, type }) =>
      ts.isIdentifier(name) && !initializer && !dotDotDotToken && !questionToken && !type,
  ) &&
  !forEachOwnScopeUse([body], isOfTheCall, () => true);

const isOfTheCall = (node: ts.Node): boolean =>
  ts.isMetaProperty(node) ||
  node.kind === ts.SyntaxKind.ThisKeyword ||
  node.kind === ts.SyntaxKind.SuperKeyword ||
  (ts.isIdentifier(node) && node.text === "arguments");

export function knownClosureSignature({ parameters, result }: KnownClosure): IrClosureSignature {
  const typeOf = (type: KnownClosure["result"]): IrType => (type === "number" ? irVal({ kind: "f64" }) : irDynamic());
  return { params: parameters.map(typeOf), returnType: typeOf(result) };
}
