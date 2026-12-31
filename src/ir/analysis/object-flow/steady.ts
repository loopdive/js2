// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9117) Expressions such as `Geometry.Vector.prototype.add`, which give the same object whenever their code runs.
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { isVarDeclarationList } from "../../../shared/var-declaration-lists.js";
import { ts as api } from "../../../ts-api.js";
import type { KnownTypes } from "./known-types.js";
import type { Known, Type } from "./known.js";
import { type AbstractObject, oneObject } from "./objects.js";

/** The one object that `node` gives in every run of its code, where finding it does nothing else and never throws. */
export function steadyObject(node: ts.Expression, known: KnownTypes): AbstractObject | undefined {
  const value = silentValue(node, known);
  return value && oneObject(value);
}

/** What `node` gives, where finding it does nothing else and never throws. */
export const silentValue = (node: ts.Expression, known: KnownTypes): Known | undefined =>
  isSilent(skipOuterExpressions(node), known) ? known.expression(node) : undefined;

/**
 * (#9151) What the one store of `Direction.FORWARD = 1;` gives, where that is a statement at the top of the file. The
 * types say whether a read can come before it, and then finds undefined.
 */
export function onlyStored(read: ts.PropertyAccessExpression, known: KnownTypes): ts.Expression | undefined {
  const object = steadyObject(read.expression, known);
  const moment = api.isIdentifier(read.name) ? object?.onlyStore(read.name.text) : undefined;
  if (moment === undefined) return undefined;
  const statement = known.flow.clock.storingAt(moment);
  if (!statement || !api.isExpressionStatement(statement)) return undefined;
  const { expression: store } = statement;
  if (!api.isBinaryExpression(store) || store.operatorToken.kind !== api.SyntaxKind.EqualsToken) return undefined;
  const { left, right } = store;
  const isIt = api.isPropertyAccessExpression(left) && steadyObject(left.expression, known) === object;
  return isIt && left.name.text === read.name.text ? right : undefined;
}

function isSilent(node: ts.Expression, known: KnownTypes): boolean {
  // The constructor of a derived class has no `this` until `super()` has returned.
  if (node.kind === api.SyntaxKind.ThisKeyword) return !api.findAncestor(node, api.isConstructorDeclaration);
  if (api.isIdentifier(node)) {
    const declaration = known.declarationOf(node);
    // A `let`, a `const` or a class throws where its declaration has not run yet.
    return (
      declaration !== undefined &&
      (known.isInitialized(node) ||
        api.isFunctionDeclaration(declaration) ||
        (api.isVariableDeclaration(declaration) &&
          api.isVariableDeclarationList(declaration.parent) &&
          isVarDeclarationList(declaration.parent)))
    );
  }
  if (!api.isPropertyAccessExpression(node) || node.questionDotToken || !api.isIdentifier(node.name)) return false;
  const { types, open } = known.expression(node.expression);
  const isPlain = (type: Type): boolean => typeof type === "object" && !type.runsCode(node.name.text);
  return !open && [...types].every(isPlain) && isSilent(skipOuterExpressions(node.expression), known);
}
