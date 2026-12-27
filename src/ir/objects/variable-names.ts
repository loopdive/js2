// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10074) Names in the source that are no members of an object: `const keys = …` reads no `Array.prototype.keys`, so a
 * program does not hold that method for it.
 */
import { isDeclaredLocalName, namesVariable } from "../../shared/binding-writes.js";
import { namesFunction } from "../../shared/named-evaluation.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { resolvesBelowGlobal } from "../analysis/ast-scope.js";
import { takenPropertyName } from "../bindings/destructuring-pattern-shape.js";

/**
 * Whether `node` is the name of a variable and can be no key. A variable of a script is a property of the global object,
 * and in the body of a `with` the name may be a member of its object.
 */
export const namesOnlyVariable = (node: ts.Identifier | ts.StringLiteralLike): boolean =>
  ts.isIdentifier(node) &&
  namesVariable(node) &&
  !givesKey(node) &&
  !isInWithBody(node, true) &&
  resolvesBelowGlobal(node);

/** Whether the variable's name `node` is also a string of the program: a property's key, or the `name` of a function. */
const givesKey = (node: ts.Identifier): boolean => {
  const { parent } = node;
  return (
    namesFunction(node) ||
    ts.isClassLike(parent) ||
    takenPropertyName(parent) === node ||
    (ts.isShorthandPropertyAssignment(parent) && parent.name === node) ||
    ts.isImportSpecifier(parent) ||
    ts.isExportSpecifier(parent) ||
    isExported(node)
  );
};

/** The namespace object of a module has a key for each name that a declaration exports. */
const isExported = (node: ts.Identifier): boolean =>
  isDeclaredLocalName(node) &&
  (ts.getCombinedModifierFlags(node.parent as ts.Declaration) & ts.ModifierFlags.Export) !== 0;
