// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Pure syntactic classifiers of classes, shared by the codegen front end and (#7840) the IR's class values: a class
// definition with code, its executable constructor and (#7841) a static member (moved here from
// `codegen/ast-modifiers.ts`, which re-exports them).

import { ts } from "../ts-api.js";
import { isAmbientDeclaration } from "./ambient-declarations.js";
import { hasDefaultModifier } from "./declaration-modifiers.js";

/** (#7840) A class definition with code: a class declaration or expression that is not ambient. */
export function isClassDefinition(node: ts.Node): node is ts.ClassLikeDeclaration {
  return ts.isClassLike(node) && !isAmbientDeclaration(node);
}

/**
 * (#7840) A class declaration with code that has a binding: its binding holds its constructor's function object.
 * (#7842) An anonymous `export default class` has the module's `*default*` binding.
 */
export function isClassValueDeclaration(node: ts.Node): node is ts.ClassDeclaration {
  return (
    isClassDefinition(node) && ts.isClassDeclaration(node) && (node.name !== undefined || hasDefaultModifier(node))
  );
}

/** (#7840) A class's name in a message: its own, or what stands for an anonymous one. */
export function classDisplayName(node: ts.ClassLikeDeclaration): string {
  return node.name?.text ?? (ts.isClassDeclaration(node) ? "<anonymous default class>" : "<anonymous class>");
}

/** A member, or any declaration, with a `static` modifier. */
export function hasStaticModifier(node: ts.Node): boolean {
  return (ts.getCombinedModifierFlags(node as ts.Declaration) & ts.ModifierFlags.Static) !== 0;
}

/**
 * (#5195 r3-4) `static constructor(){}` — TS parses it as a
 * ConstructorDeclaration carrying a `static` modifier, but per §15.7 it is an
 * ordinary static METHOD whose PropName is "constructor", NOT the class's
 * [[Construct]] body. A class may legally carry both it and a real constructor.
 */
export function isStaticCtorMethod(member: ts.ClassElement): boolean {
  return ts.isConstructorDeclaration(member) && hasStaticModifier(member) && member.body !== undefined;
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
