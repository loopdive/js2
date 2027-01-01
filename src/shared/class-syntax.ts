// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Pure syntactic classifiers of classes, shared by the codegen front end and (#7840) the IR's class values: a class
// definition with code, and its executable constructor (moved here from `codegen/ast-modifiers.ts`, which re-exports
// it).

import { ts } from "../ts-api.js";
import { isAmbientDeclaration } from "./ambient-declarations.js";
import { skipOuterExpressions } from "./binding-writes.js";
import type { IrUnitKind } from "./contracts/ir-unit-inventory.js";

/** (#7840) A class definition with code: a class declaration or expression that is not ambient. */
export function isClassDefinition(node: ts.Node): node is ts.ClassLikeDeclaration {
  return ts.isClassLike(node) && !isAmbientDeclaration(node);
}

/** Whether a class element belongs to the class itself: a member with the `static` modifier. */
export const isStaticElement = (member: ts.ClassElement): boolean =>
  (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) !== 0;

/** The decorators of a class, a class element or a parameter, in source order. */
export const decoratorsOf = (node: ts.Node): readonly ts.Decorator[] =>
  (ts.canHaveDecorators(node) && ts.getDecorators(node)) || [];

export const isDecorated = (node: ts.Node): boolean => decoratorsOf(node).length > 0;

/** The setter of the property of a getter of a class, or the getter of a setter's; none for a key that only the run knows. */
export function otherAccessor(accessor: ts.AccessorDeclaration): ts.AccessorDeclaration | undefined {
  const key = writtenKey(accessor.name);
  return (accessor.parent as ts.ClassLikeDeclaration).members.find(
    (other): other is ts.AccessorDeclaration =>
      ts.isAccessor(other) &&
      other.kind !== accessor.kind &&
      isStaticElement(other) === isStaticElement(accessor) &&
      key !== undefined &&
      writtenKey(other.name) === key,
  );
}

/** The key as the source writes it, unless only the run tells it. */
export function writtenKey(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name)) return JSON.stringify(name.text);
  const literal = ts.isComputedPropertyName(name) ? name.expression : name;
  if (ts.isNumericLiteral(literal)) return literal.text;
  return ts.isStringLiteralLike(literal) ? JSON.stringify(literal.text) : undefined;
}

/** Whether a class or one of its elements has a decorator. */
export const hasDecorators = (node: ts.ClassLikeDeclaration): boolean => [node, ...node.members].some(isDecorated);

/**
 * Whether `part`, a child of a function or a class element, is evaluated by the code that defines it: a computed name
 * (§13.2.5.4) or a decorator. Any other part is its own code's.
 */
export const isDefinitionPart = (part: ts.Node): boolean => ts.isComputedPropertyName(part) || ts.isDecorator(part);

/** The {@link isDefinitionPart} children of a function or a class element, in source order. */
export const definitionParts = (node: ts.Node): readonly ts.Node[] => {
  const { name } = node as ts.NamedDeclaration;
  return [...decoratorsOf(node), ...(name && ts.isComputedPropertyName(name) ? [name] : [])];
};

/** The parts of a class its surrounding code evaluates (§15.7.14): its decorators, its heritage and its elements' parts. */
export const classDefinitionParts = (node: ts.ClassLikeDeclaration): readonly ts.Node[] => [
  ...decoratorsOf(node),
  ...(node.heritageClauses ?? []),
  ...node.members.flatMap(definitionParts),
];

/** Whether `node`, in the class, runs only once the class exists: it is in no part that the definition evaluates. */
export const runsAfterDefinition = (node: ts.Node, definition: ts.ClassLikeDeclaration): boolean =>
  !classDefinitionParts(definition).some((part) => ts.findAncestor(node, (around) => around === part));

/** The expression of a class's `extends` clause without its parentheses, `null` included; none for a base class. */
export function classHeritage(node: ts.ClassLikeDeclaration): ts.Expression | undefined {
  const heritage = node.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
  return heritage && skipOuterExpressions(heritage.expression);
}

/** A class's `constructor`, its [[Construct]] code: not `static constructor() {}` ({@link isStaticCtorMethod}). */
export const isClassConstructor = (node: ts.Node): node is ts.ConstructorDeclaration =>
  ts.isConstructorDeclaration(node) && !isStaticElement(node);

/** A derived class's explicit `constructor`, whose unit leads with the derived frame. */
export function isDerivedConstructor(fn: ts.Node): fn is ts.ConstructorDeclaration {
  return isClassConstructor(fn) && ts.isClassLike(fn.parent) && classHeritage(fn.parent) !== undefined;
}
/** (#8329) A class statement of the script or module itself, whose code reads module bindings alone. */
export const isTopLevelClass = (node: ts.Node): node is ts.ClassDeclaration =>
  ts.isClassDeclaration(node) && ts.isSourceFile(node.parent);

/**
 * Whether `node` is the code of a field's initializer (§15.7.10) or a static block (§15.7.11), which runs as a method of
 * its own, as a function's body does. A node the compiler made has no parent.
 */
export const isInitializerCode = (node: ts.Node): boolean =>
  node.parent !== undefined &&
  ((ts.isPropertyDeclaration(node.parent) && node.parent.initializer === node) ||
    ts.isClassStaticBlockDeclaration(node.parent));

/** Where a class element lives: on each instance, or on the class. */
export type ClassPlacement = "instance" | "static";

export const placementOf = (member: ts.ClassElement): ClassPlacement =>
  isStaticElement(member) || ts.isClassStaticBlockDeclaration(member) ? "static" : "instance";

/**
 * (#8336) A field of a TypeScript class that JavaScript does not have: `declare` or `abstract`, which defines nothing
 * and evaluates neither its key nor its initializer.
 */
export const isErasedField = (field: ts.PropertyDeclaration): boolean =>
  (ts.getCombinedModifierFlags(field) & (ts.ModifierFlags.Ambient | ts.ModifierFlags.Abstract)) !== 0;

/**
 * (#8336) The fields a class defines, in order: at `placement`, what the initializer unit of that placement runs. An
 * auto-accessor without an initializer that `auto-accessor-text.ts` left is none: a class that uses one is refused at
 * select, and in a class nothing reads it defines nothing that can be observed.
 */
export function classFields(node: ts.ClassLikeDeclaration, placement?: ClassPlacement): ts.PropertyDeclaration[] {
  return node.members.filter(
    (member): member is ts.PropertyDeclaration =>
      ts.isPropertyDeclaration(member) &&
      !isErasedField(member) &&
      (placement === undefined || placementOf(member) === placement) &&
      (member.initializer !== undefined || !ts.isAutoAccessorPropertyDeclaration(member)),
  );
}

/** What an initializer unit runs besides adding private methods: a field, or a static block (§15.7.11). */
export type InitializerElement = ts.PropertyDeclaration | ts.ClassStaticBlockDeclaration;

export const isInitializerElement = (node: ts.Node): node is InitializerElement =>
  ts.isPropertyDeclaration(node) || ts.isClassStaticBlockDeclaration(node);

/** The elements the initializer unit of `placement` runs, in the source's order (§15.7.14 step 31). */
export function initializerElements(node: ts.ClassLikeDeclaration, placement: ClassPlacement): InitializerElement[] {
  const fields: ReadonlySet<ts.ClassElement> = new Set(classFields(node, placement));
  return node.members.filter(
    (member): member is InitializerElement =>
      fields.has(member) || (placement === "static" && ts.isClassStaticBlockDeclaration(member)),
  );
}

/** A private method or accessor: `#m() {}`, `get #x() {}`, `set #x(v) {}`, static or not. */
export type PrivateMethodDeclaration = (ts.MethodDeclaration | ts.AccessorDeclaration) & {
  readonly name: ts.PrivateIdentifier;
};

export const isPrivateMethod = (member: ts.ClassElement): member is PrivateMethodDeclaration =>
  (ts.isMethodDeclaration(member) || ts.isAccessor(member)) &&
  ts.isPrivateIdentifier(member.name) &&
  member.body !== undefined;

/** The private methods and accessors of a class, in order: at `placement`, the ones an object of that placement has. */
export const privateMethods = (
  node: ts.ClassLikeDeclaration,
  placement?: ClassPlacement,
): readonly PrivateMethodDeclaration[] =>
  node.members.filter(isPrivateMethod).filter((member) => placement === undefined || placementOf(member) === placement);

/** (#8458) A private field: `#x`, `#x = 1`, static or not. */
export type PrivateFieldDeclaration = ts.PropertyDeclaration & { readonly name: ts.PrivateIdentifier };

export const isPrivateField = (field: ts.PropertyDeclaration): field is PrivateFieldDeclaration =>
  ts.isPrivateIdentifier(field.name);

export type PrivateElementDeclaration = PrivateMethodDeclaration | PrivateFieldDeclaration;

/** The members of a class that declare a private name. */
export const privateElements = (node: ts.ClassLikeDeclaration): readonly PrivateElementDeclaration[] => [
  ...privateMethods(node),
  ...classFields(node).filter(isPrivateField),
];

/** (#10131) Whether a method or an accessor of `placement` has a decorator, which may add an initializer. */
export const hasDecoratedMethod = (node: ts.ClassLikeDeclaration, placement: ClassPlacement): boolean =>
  node.members.some(
    (member) => isDecorated(member) && !ts.isPropertyDeclaration(member) && placementOf(member) === placement,
  );

/**
 * (#8336) Whether a class has an initializer unit of `placement`: one that runs its elements, (#8385) on an instance
 * adds the private methods and accessors, and (#10131) runs what decorators of its methods added.
 */
export const runsInitializer = (node: ts.ClassLikeDeclaration, placement: ClassPlacement): boolean =>
  initializerElements(node, placement).length > 0 ||
  hasDecoratedMethod(node, placement) ||
  (placement === "instance" && privateMethods(node, placement).length > 0);

/**
 * The expression a computed key evaluates; none for a key that evaluates nothing: a name, or a computed string or
 * numeric literal. Syntactic on purpose: `[('x')]` and `[-1]` are evaluated as any other expression.
 */
export function evaluatedKey(name: ts.PropertyName): ts.Expression | undefined {
  if (!ts.isComputedPropertyName(name)) return undefined;
  const { expression } = name;
  const literal =
    ts.isStringLiteral(expression) || ts.isNumericLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression);
  return literal ? undefined : expression;
}

/**
 * (#8356) The computed key a class's definition evaluates for a field, which its record keeps for the initializers: an
 * auto-accessor's without an initializer too, which {@link classFields} leaves out.
 */
export const evaluatedFieldKey = (member: ts.ClassElement): ts.Expression | undefined =>
  ts.isPropertyDeclaration(member) && !isErasedField(member) ? evaluatedKey(member.name) : undefined;

/** (#8356) Whether a class's definition evaluates the key of a field, so its evaluation makes a record. */
export const evaluatesFieldKeys = (node: ts.ClassLikeDeclaration): boolean =>
  node.members.some((member) => evaluatedFieldKey(member) !== undefined);

/** (#8336) The placement of a class's initializer unit; none for a unit of any other kind. */
export function classInitializerPlacement(kind: IrUnitKind): ClassPlacement | undefined {
  if (kind === "class-instance-initializer") return "instance";
  return kind === "class-static-initializer" ? "static" : undefined;
}

/**
 * (#5195 r3-4) `static constructor(){}` — TS parses it as a
 * ConstructorDeclaration carrying a `static` modifier, but per §15.7 it is an
 * ordinary static METHOD whose PropName is "constructor", NOT the class's
 * [[Construct]] body. A class may legally carry both it and a real constructor.
 */
export function isStaticCtorMethod(member: ts.Node): member is ts.ConstructorDeclaration {
  return ts.isConstructorDeclaration(member) && isStaticElement(member) && member.body !== undefined;
}

/** Return the one executable constructor, ignoring TypeScript overload signatures. */
export function findConstructorImplementation(
  declaration: ts.ClassDeclaration | ts.ClassExpression,
): ts.ConstructorDeclaration | undefined {
  return declaration.members.find(
    (member): member is ts.ConstructorDeclaration => isClassConstructor(member) && member.body !== undefined,
  );
}
