// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8679) The built-in globals a program may reach as properties of the global object by a name it spells beside that
 * object: `verify(this, "Map")`, `Object.getOwnPropertyDescriptor(globalThis, "Map")`, `this.Map`. A member read of
 * `globalThis` stores none and aborts: a table of such reads would make the realm hold a family for each. Nor does a presence test
 * (`"Map" in this`), which needs no value: (#8414) the object's key table answers it.
 *
 * The realm stores exactly these on its global object. The set decides coverage, not correctness: a name it misses (an
 * alias of the object, a composed name) is not stored, so an access of it still aborts by name. Which of them a bare
 * reference reads from the object is `builtin-global-binding.ts`'s answer.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { planTopLevelThis } from "../functions/this-binding.js";
import { literalFieldName } from "../objects/literal-field-name.js";
import { HELD_GLOBALS } from "../program/builtin-prototype-keys.js";

// Not `readsGlobalThisObject`: whether a name is pristine depends on the names found here.
const topLevelThis = planTopLevelThis();

const isScriptThis = (node: ts.Expression): boolean => topLevelThis(skipOuterExpressions(node)) === "script";

/** Whether `node` spells the global object: `globalThis`, a Script's top-level `this`, or a variable of `aliases`. */
function spellsGlobalObject(node: ts.Expression, aliases: ReadonlySet<string>): boolean {
  const object = skipOuterExpressions(node);
  return (
    (ts.isIdentifier(object) && (object.text === "globalThis" || aliases.has(object.text))) || isScriptThis(object)
  );
}

/** (#9075) The names that `var global = this` gives the global object anywhere in the program. */
function globalObjectAliases(sourceFiles: readonly ts.SourceFile[]): ReadonlySet<string> {
  const names = new Set<string>();
  for (const { statements } of sourceFiles)
    for (const statement of statements)
      for (const { name, initializer } of ts.isVariableStatement(statement)
        ? statement.declarationList.declarations
        : [])
        if (ts.isIdentifier(name) && initializer && isScriptThis(initializer)) names.add(name.text);
  return names;
}

/** The literal keys `node` passes beside the global object, as a call, or reads of a script's `this` or an alias. */
function keysBesideGlobalObject(node: ts.Node, aliases: ReadonlySet<string>): readonly string[] {
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    const key = literalFieldName(node);
    const { expression } = node;
    const isRead = key !== undefined && (isScriptThis(expression) || spellsAlias(expression, aliases));
    return isRead ? [key] : [];
  }
  if (!ts.isCallExpression(node) || !node.arguments.some((given) => spellsGlobalObject(given, aliases))) return [];
  return node.arguments.map(skipOuterExpressions).flatMap((key) => (ts.isStringLiteralLike(key) ? [key.text] : []));
}

function spellsAlias(node: ts.Expression, aliases: ReadonlySet<string>): boolean {
  const object = skipOuterExpressions(node);
  return ts.isIdentifier(object) && aliases.has(object.text);
}

export function globalNamesByKey(sourceFiles: readonly ts.SourceFile[]): ReadonlySet<string> {
  const names = new Set<string>();
  const aliases = globalObjectAliases(sourceFiles);
  const visit = (node: ts.Node): void => {
    for (const key of keysBesideGlobalObject(node, aliases)) if (HELD_GLOBALS.has(key)) names.add(key);
    ts.forEachChild(node, visit);
  };
  for (const source of sourceFiles)
    if (source.text.includes("this") || source.text.includes("globalThis") || source.text.includes("\\")) visit(source);
  return names;
}
