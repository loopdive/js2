// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8113) The two syntaxes of a destructuring pattern read as one shape, so one walker (`dynamic-binding-pattern.ts`)
// lowers both: a binding pattern (§14.3.3: a declaration's, a parameter's, a for-of head's) and an assignment pattern
// (§13.15.5: an array or object literal left of `=` or as a for-of head). Only the leaves differ: a binding element
// that names an identifier, or a DestructuringAssignmentTarget expression.
import { ts } from "../../ts-api.js";
import { isForOfVarHeadList, isVarDeclarationList } from "../../shared/var-declaration-lists.js";
import { type BindingLeaf, bindingDeclarationList, isBindingLeaf } from "./binding-pattern-plan.js";
import { demoteToLegacy } from "../outcomes.js";

/** An array or object literal read as an AssignmentPattern. */
export type AssignmentPattern = ts.ArrayLiteralExpression | ts.ObjectLiteralExpression;

export function isAssignmentPattern(node: ts.Node): node is AssignmentPattern {
  return ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node);
}

/** What an element stores into: a nested pattern, or a leaf. */
export type PatternTarget<Pattern, Leaf> = { readonly pattern: Pattern } | { readonly leaf: Leaf };

export interface PatternElement<Pattern, Leaf> {
  readonly target: PatternTarget<Pattern, Leaf>;
  readonly initializer: ts.Expression | undefined;
}

/** An object pattern's element reads the property `key` names. */
export interface PatternProperty<Pattern, Leaf> extends PatternElement<Pattern, Leaf> {
  readonly key: ts.PropertyName;
}

/** A pattern's elements in source order: an array pattern's elisions are `undefined`, its rest element comes last. */
export type PatternShape<Pattern, Leaf> = { readonly rest: PatternTarget<Pattern, Leaf> | undefined } & (
  | { readonly kind: "array"; readonly elements: readonly (PatternElement<Pattern, Leaf> | undefined)[] }
  | { readonly kind: "object"; readonly properties: readonly PatternProperty<Pattern, Leaf>[] }
);

/** Whether `node` runs CopyDataProperties: a spread in an object literal or pattern, or an object pattern's rest. */
export const copiesDataProperties = (node: ts.Node): boolean =>
  ts.isSpreadAssignment(node) ||
  (ts.isBindingElement(node) && node.dotDotDotToken !== undefined && ts.isObjectBindingPattern(node.parent));

export function bindingPatternShape(pattern: ts.BindingPattern): PatternShape<ts.BindingPattern, BindingLeaf> {
  const all: readonly ts.ArrayBindingElement[] = pattern.elements;
  const rest = all.find(
    (element): element is ts.BindingElement => !ts.isOmittedExpression(element) && !!element.dotDotDotToken,
  );
  const target = (element: ts.BindingElement): PatternTarget<ts.BindingPattern, BindingLeaf> =>
    isBindingLeaf(element) ? { leaf: element } : { pattern: element.name as ts.BindingPattern };
  if (ts.isObjectBindingPattern(pattern))
    return {
      kind: "object",
      properties: pattern.elements
        .filter((element) => element !== rest)
        .map((element) => ({
          key: element.propertyName ?? (element.name as ts.Identifier),
          target: target(element),
          initializer: element.initializer,
        })),
      rest: rest && target(rest),
    };
  return {
    kind: "array",
    elements: all
      .filter((element) => element !== rest)
      .map((element) =>
        ts.isOmittedExpression(element) ? undefined : { target: target(element), initializer: element.initializer },
      ),
    rest: rest && target(rest),
  };
}

export function assignmentPatternShape(pattern: AssignmentPattern): PatternShape<AssignmentPattern, ts.Expression> {
  if (ts.isObjectLiteralExpression(pattern)) {
    const rest = pattern.properties.find(ts.isSpreadAssignment);
    return {
      kind: "object",
      properties: pattern.properties.filter((property) => property !== rest).map(assignmentProperty),
      rest: rest && assignmentTarget(rest.expression),
    };
  }
  const rest = pattern.elements.find(ts.isSpreadElement);
  return {
    kind: "array",
    elements: pattern.elements
      .filter((element) => element !== rest)
      .map((element) => (ts.isOmittedExpression(element) ? undefined : withDefault(element))),
    rest: rest && assignmentTarget(rest.expression),
  };
}

/** §13.15.5.6 AssignmentProperty: `name`, `name = default` or `key: target` (with its own default). */
function assignmentProperty(property: ts.ObjectLiteralElementLike): PatternProperty<AssignmentPattern, ts.Expression> {
  if (ts.isShorthandPropertyAssignment(property))
    return { key: property.name, target: { leaf: property.name }, initializer: property.objectAssignmentInitializer };
  if (ts.isPropertyAssignment(property)) return { key: property.name, ...withDefault(property.initializer) };
  return demoteToLegacy(
    "destructuring-param-complex",
    `ir/from-ast: ${ts.SyntaxKind[property.kind]} in an object assignment pattern`,
  );
}

/** An AssignmentElement: a target, or `target = default`. */
function withDefault(element: ts.Expression): PatternElement<AssignmentPattern, ts.Expression> {
  return isPlainAssignment(element)
    ? { target: assignmentTarget(element.left), initializer: element.right }
    : { target: assignmentTarget(element), initializer: undefined };
}

function assignmentTarget(target: ts.Expression): PatternTarget<AssignmentPattern, ts.Expression> {
  return isAssignmentPattern(target) ? { pattern: target } : { leaf: target };
}

/**
 * Whether TypeScript types `node` by an assignment pattern rather than by where its value lands: the pattern, a
 * pattern nested in it or a target (written, never read), the value the assignment reads and the elements and
 * property values of a literal there (contextually typed by the pattern, but stored into its targets), and the name
 * of such a property (the checker links it to the pattern's property). Each target's store checks the value it gets.
 */
export function isTypedByAssignmentPattern(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return isTypedByAssignmentPattern(parent.initializer);
  return isAssignmentPatternPart(node) || isAssignmentPatternSource(node);
}

/**
 * Whether the name `id` is written as an assignment pattern's target or by a for-of head: `for (id of v)`, and
 * (#8115) a name a `for (var … of v)` head declares, which each step assigns.
 */
export function isAssignedByPatternOrForOfHead(id: ts.Identifier): boolean {
  return (
    (ts.isForOfStatement(id.parent) && id.parent.initializer === id) ||
    isForOfVarHeadName(id) ||
    isAssignmentPatternPart(id)
  );
}

/** Whether each step of a for-in writes the name `id`: `for (id in o)`, or the name a `for (var id in o)` head declares. */
export function isForInHeadName(id: ts.Identifier): boolean {
  const { parent } = id;
  if (ts.isForInStatement(parent)) return parent.initializer === id;
  if (!ts.isVariableDeclaration(parent) || parent.name !== id) return false;
  const list = parent.parent;
  return ts.isVariableDeclarationList(list) && isVarDeclarationList(list) && ts.isForInStatement(list.parent);
}

function isForOfVarHeadName(id: ts.Identifier): boolean {
  const declaration = id.parent;
  if (!(ts.isVariableDeclaration(declaration) || ts.isBindingElement(declaration)) || declaration.name !== id)
    return false;
  return isForOfVarHeadList(bindingDeclarationList(declaration));
}

function isAssignmentPatternPart(node: ts.Node): boolean {
  const parent = node.parent;
  if (isAssignmentPattern(node) && isPatternRootPosition(node, parent)) return true;
  if (ts.isArrayLiteralExpression(parent) || ts.isSpreadElement(parent) || ts.isParenthesizedExpression(parent))
    return isAssignmentPatternPart(parent);
  if (isPlainAssignment(parent) && parent.left === node) return isAssignmentPatternPart(parent);
  if (
    (ts.isPropertyAssignment(parent) && parent.initializer === node) ||
    (ts.isShorthandPropertyAssignment(parent) && parent.name === node) ||
    ts.isSpreadAssignment(parent)
  )
    return isAssignmentPatternPart(parent.parent);
  return false;
}

function isAssignmentPatternSource(node: ts.Node): boolean {
  const parent = node.parent;
  if (isPlainAssignment(parent) && parent.right === node) return isAssignmentPattern(parent.left);
  if (ts.isArrayLiteralExpression(parent) || ts.isParenthesizedExpression(parent))
    return isAssignmentPatternSource(parent);
  return ts.isPropertyAssignment(parent) && parent.initializer === node && isAssignmentPatternSource(parent.parent);
}

function isPatternRootPosition(pattern: AssignmentPattern, parent: ts.Node): boolean {
  return (
    (isPlainAssignment(parent) && parent.left === pattern) ||
    ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === pattern)
  );
}

function isPlainAssignment(node: ts.Node): node is ts.BinaryExpression {
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken;
}
