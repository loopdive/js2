// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Pure syntactic classifiers of classes, shared by the codegen front end and (#7840) the IR's class values: a class
// definition with code, and its executable constructor (moved here from `codegen/ast-modifiers.ts`, which re-exports
// it).

import { ts } from "../ts-api.js";
import { isAmbientDeclaration } from "./ambient-declarations.js";

/** (#7840) A class definition with code: a class declaration or expression that is not ambient. */
export function isClassDefinition(node: ts.Node): node is ts.ClassLikeDeclaration {
  return ts.isClassLike(node) && !isAmbientDeclaration(node);
}

/**
 * (#5195 r3-4) `static constructor(){}` — TS parses it as a
 * ConstructorDeclaration carrying a `static` modifier, but per §15.7 it is an
 * ordinary static METHOD whose PropName is "constructor", NOT the class's
 * [[Construct]] body. A class may legally carry both it and a real constructor.
 */
export function isStaticCtorMethod(member: ts.ClassElement): boolean {
  return (
    ts.isConstructorDeclaration(member) &&
    (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) !== 0 &&
    member.body !== undefined
  );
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
