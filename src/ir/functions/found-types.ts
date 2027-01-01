// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9554) The types that the object flow (`object-flow/known-types.ts`) finds in a JavaScript file, where the
 * compiler asked TypeScript's inference before (`checker/value-types.ts`).
 */
import type { FoundType, FoundTypes } from "../../shared/found-types.js";
import { isValueReference } from "../../shared/intrinsic-prototype-writes.js";
import { isLetOrConstDeclarationList } from "../../shared/var-declaration-lists.js";
import {
  type IdentifierWrite,
  identifierValueSymbol,
  identifierWritesOf,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { isStaticElement } from "../../shared/class-syntax.js";
import { isFunctionConstructor, referencesOwnNewTarget } from "../../shared/new-target-reads.js";
import { ts } from "../../ts-api.js";
import { materializesStableArguments } from "../analysis/ast-scope.js";
import { handedOnOperands } from "../analysis/carrier-expression.js";
import {
  isArray,
  isNothing,
  isNumber,
  isPrimitive,
  isText,
  type Known,
  objectsOf,
  onlyHolds,
  type Type,
} from "../analysis/object-flow/known.js";
import { onlyBuiltIn } from "../analysis/object-flow/only-built-in.js";
import { leastFixpointOfQuestions } from "../analysis/least-fixpoint.js";
import { type Assumptions, type KnownTypes, knownTypesInTime } from "../analysis/object-flow/known-types.js";
import { isFunction } from "../analysis/object-flow/source-index.js";
import { isToNumericOperation } from "../analysis/operand-admissibility.js";
import { initializedVariables, literalBindingType, preparedOtherWrites } from "../modules/module-binding-script-var.js";
import { irFunctionBodyReturnsValue, returnedExpressions } from "./function-body-shape.js";
import { isDeclaredNumber } from "./number-parameters.js";

/** The flow over a file whose proven parameters are declared. `checker` answers what names mean. */
export const declaredFlow = (
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  assumptions: Pick<Assumptions, "isScript" | "guardsKeys" | "hasLibrary" | "modules" | "proven" | "mostCalls">,
): KnownTypes | undefined => knownTypesInTime(source, checker, { proven: annotatedPrimitive, ...assumptions });

const WITHOUT_FLOW: FoundTypes = {
  ofValue: () => undefined,
  ofDeclaration: () => undefined,
  holderOf: () => undefined,
  membersOf: () => undefined,
  // (#10023) A declaration without a value return needs no flow to prove a void result.
  // Leave functions that can need hidden parameters on their existing value-export path.
  ofResult: (fn) =>
    ts.isFunctionDeclaration(fn) &&
    fn.body &&
    isFunctionConstructor(fn) &&
    !irFunctionBodyReturnsValue(fn.body) &&
    !referencesOwnNewTarget(fn) &&
    !materializesStableArguments(fn, true)
      ? "undefined"
      : undefined,
};

/**
 * `checker` finds the stores into a variable. An undefined that stands for a missing element is not the value's own, and
 * (#9946) neither is a BigInt of a numeric operator that may give a number as well: who uses the value asks for the one,
 * and who builds the operator (`mayAnswerBigInt`) for the other. What a function answers is a value of any type then.
 */
export function foundTypes(flow: KnownTypes | undefined, checker: ts.TypeChecker): FoundTypes {
  if (!flow) return WITHOUT_FLOW;
  const solved = leastFixpointOfQuestions();
  const startsUndefined = solved((declaration: ts.Declaration): boolean => {
    if (!ts.isVariableDeclaration(declaration)) return true;
    // Each value that the loop gets in turn, one of which may be undefined, as a missing element is.
    if (ts.isForOfStatement(declaration.parent.parent)) return false;
    return !declaration.initializer || givesUndefined(declaration.initializer);
  });
  const answersUndefined = solved(
    (fn: ts.Node): boolean => !isFunction(fn) || returnedExpressions(fn)?.some(givesUndefined) !== false,
  );
  /** Whether the expression may give an undefined of its own. */
  const givesUndefined = (expression: ts.Expression): boolean => {
    const node = skipOuterExpressions(expression);
    if (ts.isElementAccessExpression(node) || takesElement(node, flow) || !flow.expression(node).types.has("undefined"))
      return false;
    if (ts.isConditionalExpression(node)) return givesUndefined(node.whenTrue) || givesUndefined(node.whenFalse);
    if (ts.isCallExpression(node))
      return !onlyHolds(
        flow.expression(node.expression),
        (type) => typeof type === "object" && typeof type.origin.at === "object" && !answersUndefined(type.origin.at),
      );
    const declaration = ts.isIdentifier(node) ? flow.declarationOf(node) : undefined;
    return !declaration || startsUndefined(declaration);
  };
  const holdsOwnBigInt = solved((declaration: ts.Declaration): boolean => {
    if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return true;
    if (!flow.declared(declaration).types.has("bigint")) return false;
    if (!declaration.initializer || givesOwnBigInt(declaration.initializer)) return true;
    return preparedOtherWrites(checker, declaration.name)?.some(storesOwnBigInt) !== false;
  });
  const storesOwnBigInt = (write: IdentifierWrite): boolean =>
    write.kind === "value" ? givesOwnBigInt(write.expr) : write.kind !== "numeric" && write.kind !== "key";
  /** Whether the expression may give a BigInt of its own. Remembered, since each part of a long sum is asked for too. */
  const givesOwnBigInt = solved((expression: ts.Expression): boolean => {
    const node = skipOuterExpressions(expression);
    const { types } = flow.expression(node);
    if (!types.has("bigint")) return false;
    if (isToNumericOperation(node)) return types.size === 1;
    return handsOn(node, givesOwnBigInt, holdsOwnBigInt);
  });
  /**
   * (#9987) Whether the expression may give anything but a number, or would: an operand that only throws leaves the flow
   * with nothing.
   */
  const givesOther = solved((expression: ts.Expression): boolean => {
    const node = skipOuterExpressions(expression);
    const known = flow.expression(node);
    if (!isNothing(known)) return !onlyHolds(known, isNumber);
    return !isToNumericOperation(node) && handsOn(node, givesOther, holdsOther);
  });
  const holdsOther = (declaration: ts.Declaration): boolean => {
    if (!ts.isVariableDeclaration(declaration)) return true;
    const known = flow.declared(declaration);
    if (!isNothing(known)) return !onlyHolds(known, isNumber);
    return !declaration.initializer || givesOther(declaration.initializer);
  };
  /** Whether `gives` holds for an operand that is the value of `node`, or `holds` for the variable that it reads. */
  const handsOn = (
    node: ts.Expression,
    gives: (operand: ts.Expression) => boolean,
    holds: (declaration: ts.Declaration) => boolean,
  ): boolean => {
    const operands = handedOnOperands(node);
    if (operands.length > 0) return operands.some(gives);
    const declaration = ts.isIdentifier(node) ? flow.declarationOf(node) : undefined;
    return !declaration || holds(declaration);
  };
  return {
    ofValue: (node) =>
      givesOther(node) ? oneType(flow.expression(node), givesUndefined(node), givesOwnBigInt(node)) : "number",
    ofDeclaration: (declaration) =>
      holdsOther(declaration)
        ? oneType(flow.declared(declaration), startsUndefined(declaration), holdsOwnBigInt(declaration))
        : "number",
    ofResult: (fn) => (isFunction(fn) ? oneType(flow.declared(fn), answersUndefined(fn), true) : undefined),
    holderOf: (node) => holderOf(node, flow),
    membersOf: (receiver, key) => membersOf(flow.expression(receiver), key),
  };
}

/** Whether an array, of whatever type, gives up its last or first element, or undefined where it has none. */
const takesElement = (node: ts.Expression, flow: KnownTypes): boolean =>
  ts.isCallExpression(node) &&
  ["Array.prototype.pop", "Array.prototype.shift"].includes(onlyBuiltIn(flow.expression(node.expression)) ?? "");

function holderOf(node: ts.PropertyAccessExpression, flow: KnownTypes): string | undefined {
  if (node.name.text === "length") return onlyHolds(flow.expression(node.expression), isArray) ? "Array" : undefined;
  return /^(\w+)\.prototype\.\w+$/.exec(onlyBuiltIn(flow.expression(node)) ?? "")?.[1];
}

/** The members of the classes of all that the receiver can be; undefined where some of it has none. */
function membersOf(receiver: Known, key: string): readonly ts.ClassElement[] | undefined {
  if (receiver.open) return undefined;
  const found = objectsOf(receiver).map((object) => {
    for (const { origin } of object.chain()) {
      const { at } = origin;
      if (typeof at === "string" || !ts.isClassLike(at)) continue;
      const isStatic = object.origin.at === at && object.code !== undefined;
      const member = at.members.find((each) => isStaticElement(each) === isStatic && nameOf(each) === key);
      if (member) return member;
    }
    return undefined;
  });
  const members = new Set(found.filter((member) => member !== undefined));
  return members.size === 0 || !found.includes(undefined) ? [...members] : undefined;
}
const nameOf = ({ name }: ts.ClassElement): string | undefined =>
  name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined;

/** The one type of the value, apart from an `undefined` and a BigInt that are not its own. */
function oneType({ types, open }: Known, ownUndefined: boolean, ownBigInt: boolean): FoundType | undefined {
  if (open) return undefined;
  const found = new Set([...types].map(foundType));
  if (!ownUndefined) found.delete("undefined");
  if (!ownBigInt) found.delete("bigint");
  const [type, ...others] = found;
  return others.length === 0 ? type : undefined;
}

function foundType(type: Type): FoundType | undefined {
  if (isNumber(type)) return "number";
  if (isText(type)) return "string";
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

/**
 * A private module lexical initialized to a literal has that type at every successful read if
 * nothing writes its name. The read still needs its usual initialization proof or TDZ check.
 * Let the first other question pay for the file's object flow, once, including a failed analysis.
 */
export function moduleTypes(
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  analyze: () => KnownTypes | undefined,
): FoundTypes {
  const literals = privateLiterals(source, checker);
  if (!literals.size) return foundTypes(analyze(), checker);
  let complete: FoundTypes | undefined;
  const all = () => (complete ??= foundTypes(analyze(), checker));
  const local = (node: ts.Expression) => {
    if (!ts.isIdentifier(node) || !isValueReference(node)) return undefined;
    const declaration = identifierValueSymbol(checker, node)?.valueDeclaration;
    return declaration && literals.get(declaration);
  };
  return {
    ofDeclaration: (declaration) => literals.get(declaration) ?? all().ofDeclaration(declaration),
    ofValue: (node) => local(node) ?? all().ofValue(node),
    ofResult: (fn) => all().ofResult(fn),
    holderOf: (node) => all().holderOf(node),
    membersOf: (receiver, key) => all().membersOf(receiver, key),
  };
}

function privateLiterals(source: ts.SourceFile, checker: ts.TypeChecker): Map<ts.Declaration, FoundType> {
  const literals = new Map<ts.Declaration, FoundType>();
  const byName = new Map<string, ts.VariableDeclaration>();
  // `source` is a module, whose variables no other file decides.
  const isInitializedAtTop = initializedVariables(checker, [source]);
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement) || !isLetOrConstDeclarationList(statement.declarationList)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const type = literalBindingType(declaration);
      if (!type || !ts.isIdentifier(declaration.name) || !isInitializedAtTop(declaration)) continue;
      byName.set(declaration.name.text, declaration);
      literals.set(declaration, type);
    }
  }
  // Even a write in a parameter default can reach past a body-local var. Count all stores by
  // spelling to rule them out. Reads above still have to resolve to the exact declaration.
  const exclude = (name: string) => {
    const declaration = byName.get(name);
    if (declaration) literals.delete(declaration);
  };
  const visit = (node: ts.Node): void => {
    if (!literals.size) return;
    if (ts.isExportSpecifier(node)) exclude((node.propertyName ?? node.name).text);
    for (const { target } of identifierWritesOf(node)) exclude(target.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return literals;
}
