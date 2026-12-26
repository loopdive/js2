// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9173) The function literals whose every call the source spells as `f(…)`, though `f` is a variable, a parameter or
 * another value: the object flow follows the literal to each place that calls it. Such a call needs no dispatcher, no
 * `this` and no argument count, and hands numbers over as numbers.
 *
 * The literals one call can reach share their calls' form, so they are decided together, with everything else those
 * calls' other callees are called by.
 */
import { forEachOwnScopeUse } from "../../shared/body-references-own-this.js";
import type { KnownClosure } from "../../shared/known-closures.js";
import { forEachChild, ts } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { prototypeMethodCandidate } from "../analysis/prototype-method-targets.js";
import { isNumber, objectsOf, onlyHolds } from "../analysis/object-flow/known.js";
import { takesConstantType } from "./number-parameters.js";
import { type IrClosureSignature, irDynamic, irVal, type IrType } from "../core/types.js";

type Literal = ts.ArrowFunction | ts.FunctionExpression;

export interface KnownClosureGroup {
  readonly literals: ReadonlySet<Literal>;
  readonly calls: ReadonlySet<ts.CallExpression>;
  readonly closure: KnownClosure;
}

export function knownClosures(sources: Iterable<ts.SourceFile>, types: KnownTypes): readonly KnownClosureGroup[] {
  const plain = new Set([...sources].flatMap((source) => [...plainLiterals(source)]));
  const seen = new Set<Literal>();
  const groups: KnownClosureGroup[] = [];
  for (const first of plain) {
    if (seen.has(first)) continue;
    const { literals, calls, isKnown } = reachedWith(first, plain, types);
    literals.forEach((each) => seen.add(each));
    if (isKnown) groups.push({ literals, calls, closure: formOf(first, [...literals], types) });
  }
  return groups;
}

/** `first`, the literals its calls can reach as well, and so on; `isKnown` if those calls reach nothing else. */
function reachedWith(first: Literal, plain: ReadonlySet<ts.Node | string>, types: KnownTypes) {
  const literals = new Set([first]);
  const calls = new Set<ts.CallExpression>();
  let isKnown = true;
  for (const literal of literals) {
    const callers = types.flow.functions.callersOf(literal);
    if (callers.size === 0) isKnown = false;
    for (const at of callers) {
      if (!isPlainCall(at)) {
        isKnown = false;
        continue;
      }
      if (at.arguments.length !== literal.parameters.length) isKnown = false;
      if (calls.has(at)) continue;
      calls.add(at);
      const callee = types.expression(at.expression);
      const callees = objectsOf(callee).flatMap(({ origin }) => (plain.has(origin.at) ? [origin.at as Literal] : []));
      if (callee.open || callees.length !== callee.types.size) isKnown = false;
      callees.forEach((each) => literals.add(each));
    }
  }
  return { literals, calls, isKnown };
}

function formOf(first: Literal, literals: readonly Literal[], types: KnownTypes): KnownClosure {
  const typeOf = (isTyped: (literal: Literal) => boolean) => (literals.every(isTyped) ? "number" : "any");
  const isNumeric = (declaration: ts.ParameterDeclaration | Literal): boolean =>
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

/** The literals that take their parameters as they come, run to their end, and do not look at how they were called. */
function plainLiterals(source: ts.SourceFile): ReadonlySet<Literal> {
  const found = new Set<Literal>();
  const visit = (node: ts.Node): void => {
    if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && isPlain(node) && !isMethod(node))
      found.add(node);
    forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * A method of a prototype is called through what each site remembers of its receivers. The read of the method is part of
 * that: with a form of its own the literal leaves it, and with it all that the program remembers of the prototype.
 */
const isMethod = (literal: Literal): boolean => prototypeMethodCandidate(literal) !== undefined;

const isPlain = ({ name, asteriskToken, modifiers, type, parameters, body }: Literal): boolean =>
  !name &&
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
