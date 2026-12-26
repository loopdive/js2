// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9554) The types that the object flow (`object-flow/known-types.ts`) finds in a JavaScript file, where the
 * compiler asked TypeScript's inference before (`checker/flow-checker.ts`).
 */
import type { FoundType, FoundTypes } from "../../shared/found-types.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { leastFixpoint } from "../analysis/least-fixpoint.js";
import { isNumber, isPrimitive, type Known, onlyHolds, type Type } from "../analysis/object-flow/known.js";
import { type Assumptions, type KnownTypes, knownTypesInTime } from "../analysis/object-flow/known-types.js";
import { isFunction } from "../analysis/object-flow/source-index.js";
import { initialValue } from "../dynamic/missing-numbers.js";
import { returnedExpressions } from "./function-body-shape.js";
import { isDeclaredNumber } from "./number-parameters.js";

/** The flow over a file whose proven parameters are declared. `checker` answers what names mean. */
export const declaredFlow = (
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  assumptions: Pick<Assumptions, "isScript" | "guardsKeys">,
): KnownTypes | undefined => knownTypesInTime(source, checker, { ...assumptions, proven: annotatedPrimitive });

const NOTHING_FOUND: FoundTypes = {
  ofValue: () => undefined,
  ofDeclaration: () => undefined,
  ofResult: () => undefined,
};

export function foundTypes(flow: KnownTypes | undefined): FoundTypes {
  if (!flow) return NOTHING_FOUND;
  /**
   * The value may be nothing: an undefined that was read under no key. Whoever uses a value asks for a missing element
   * itself, and of a variable also for later stores and for reads before its start, so its start alone counts here.
   */
  const mayBeNothing = (expression: ts.Expression): boolean => {
    const node = skipOuterExpressions(expression);
    if (ts.isElementAccessExpression(node) || !flow.expression(node).types.has("undefined")) return false;
    if (ts.isConditionalExpression(node)) return mayBeNothing(node.whenTrue) || mayBeNothing(node.whenFalse);
    if (ts.isCallExpression(node)) return !onlyHolds(flow.expression(node.expression), answersSomething);
    const declaration = ts.isIdentifier(node) ? flow.declarationOf(node) : undefined;
    return !declaration || mayGiveNothing(declaration);
  };
  /** The same for what a variable starts with, or a function answers. */
  const mayGiveNothing = leastFixpoint((giver: ts.Node) => givenBy(giver)?.some(mayBeNothing) !== false);
  const answersSomething = (type: Type): boolean =>
    typeof type !== "string" && typeof type.origin.at !== "string" && !mayGiveNothing(type.origin.at);
  return {
    ofValue: (node) => oneType(flow.expression(node), mayBeNothing(node)),
    ofDeclaration: (declaration) => oneType(flow.declared(declaration), mayGiveNothing(declaration)),
    ofResult: (fn) => (isFunction(fn) ? oneType(flow.declared(fn), mayGiveNothing(fn)) : undefined),
  };
}

/** What a function may answer, or a variable starts with. */
const givenBy = (giver: ts.Node): readonly ts.Expression[] | undefined =>
  isFunction(giver) ? returnedExpressions(giver) : initialValue(giver);

/** The one type of the value, apart from an undefined that its user asks for. */
function oneType({ types, open }: Known, orNothing: boolean): FoundType | undefined {
  if (open) return undefined;
  const found = new Set([...types].map(foundType));
  if (!orNothing && found.size > 1) found.delete("undefined");
  const [type, ...others] = found;
  return others.length === 0 ? type : undefined;
}

function foundType(type: Type): FoundType | undefined {
  if (isNumber(type)) return "number";
  if (isPrimitive(type)) return type === "symbol" ? undefined : (type as Exclude<FoundType, "function" | "object">);
  // A String object is iterated and joined as a string is, which "object" would deny.
  if (type.name === "String") return undefined;
  return type.name === "Function" ? "function" : "object";
}

/** The type of a parameter that the compiler proved for every call (`proven-types.ts`) and declared. */
function annotatedPrimitive(node: ts.Node): string | undefined {
  if (!ts.isParameter(node)) return undefined;
  if (isDeclaredNumber(node)) return "number";
  return node.type?.kind === ts.SyntaxKind.StringKeyword ? "string" : undefined;
}
