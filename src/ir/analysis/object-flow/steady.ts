// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9117) Expressions such as `Geometry.Vector.prototype.add`, which give the same object whenever their code runs.
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { isVarDeclarationList } from "../../../shared/var-declaration-lists.js";
import { ts as api } from "../../../ts-api.js";
import type { KnownTypes } from "./known-types.js";
import type { Type } from "./known.js";
import type { AbstractObject } from "./objects.js";

/** The one object that `node` gives in every run of its code, where finding it does nothing else and never throws. */
export function steadyObject(node: ts.Expression, known: KnownTypes): AbstractObject | undefined {
  const { types, open } = known.expression(node);
  const [object, ...others] = types;
  const isOne = !open && others.length === 0 && typeof object === "object" && object.origin.isOnlyOne();
  return isOne && isSilent(skipOuterExpressions(node), known) ? object : undefined;
}

function isSilent(node: ts.Expression, known: KnownTypes): boolean {
  if (api.isIdentifier(node)) {
    const declaration = known.declarationOf(node);
    // A `let`, a `const` or a class throws where it is read too early.
    return (
      declaration !== undefined &&
      (api.isFunctionDeclaration(declaration) ||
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
