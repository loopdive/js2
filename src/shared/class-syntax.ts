// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Pure syntactic classifiers of classes, shared by the codegen front end and (#7840) the IR's class values: a class
// definition with code, and its executable constructor (moved here from `codegen/ast-modifiers.ts`, which re-exports
// it).

import { ts } from "../ts-api.js";
import { isAmbientDeclaration } from "./ambient-declarations.js";
import type { IrUnitKind } from "./contracts/ir-unit-inventory.js";

/** (#7840) A class definition with code: a class declaration or expression that is not ambient. */
export function isClassDefinition(node: ts.Node): node is ts.ClassLikeDeclaration {
  return ts.isClassLike(node) && !isAmbientDeclaration(node);
}

/** Whether a class element belongs to the class itself: a member with the `static` modifier. */
export const isStaticElement = (member: ts.ClassElement): boolean =>
  (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) !== 0;

/** (#8329) A class statement of the script or module itself, whose code reads module bindings alone. */
export const isTopLevelClass = (node: ts.Node): node is ts.ClassDeclaration =>
  ts.isClassDeclaration(node) && ts.isSourceFile(node.parent);

/**
 * Whether `node` is a field's initializer, which runs as a method of its own (§15.7.10), as a function's body does. A
 * node the compiler made has no parent.
 */
export const isFieldInitializer = (node: ts.Node): boolean =>
  node.parent !== undefined && ts.isPropertyDeclaration(node.parent) && node.parent.initializer === node;

/** Where a class element lives: on each instance, or on the class. */
export type ClassPlacement = "instance" | "static";

/**
 * (#8336) A field of a TypeScript class that JavaScript does not have: `declare` or `abstract`, which defines nothing
 * and evaluates neither its key nor its initializer.
 */
export const isErasedField = (field: ts.PropertyDeclaration): boolean =>
  (ts.getCombinedModifierFlags(field) & (ts.ModifierFlags.Ambient | ts.ModifierFlags.Abstract)) !== 0;

/**
 * (#8336) The fields a class defines, in order: at `placement`, what the initializer unit of that placement runs. A
 * private field or an auto-accessor without an initializer is none until it has a lowering: a class that uses one is
 * refused at select, and in a class nothing reads it defines nothing that can be observed.
 */
export function classFields(node: ts.ClassLikeDeclaration, placement?: ClassPlacement): ts.PropertyDeclaration[] {
  return node.members.filter(
    (member): member is ts.PropertyDeclaration =>
      ts.isPropertyDeclaration(member) &&
      !isErasedField(member) &&
      (placement === undefined || isStaticElement(member) === (placement === "static")) &&
      (member.initializer !== undefined ||
        !(ts.isPrivateIdentifier(member.name) || ts.isAutoAccessorPropertyDeclaration(member))),
  );
}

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
export function isStaticCtorMethod(member: ts.ClassElement): boolean {
  return ts.isConstructorDeclaration(member) && isStaticElement(member) && member.body !== undefined;
}

/** Return the one executable constructor, ignoring TypeScript overload signatures. */
export function findConstructorImplementation(
  declaration: ts.ClassDeclaration | ts.ClassExpression,
): ts.ConstructorDeclaration | undefined {
  return declaration.members.find(
    (member): member is ts.ConstructorDeclaration =>
      ts.isConstructorDeclaration(member) && member.body !== undefined && !isStaticCtorMethod(member),
  );
}
