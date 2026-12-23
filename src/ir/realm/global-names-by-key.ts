// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8679) The built-in globals a program may reach as properties of the global object by a name it spells beside that
 * object: `verify(this, "Map")`, `Object.getOwnPropertyDescriptor(globalThis, "Map")`, `"Map" in this`. A member read
 * (`globalThis.Map`) stores none and aborts: a table of such reads would make the realm hold a family for each.
 *
 * The realm stores exactly these on its global object. The set decides coverage, not correctness: a name it misses (an
 * alias of the object, a composed name) is not stored, so an access of it still aborts by name. Which of them a bare
 * reference reads from the object is `builtin-global-binding.ts`'s answer.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { planTopLevelThis } from "../functions/this-binding.js";
import { HELD_GLOBAL_NAMES } from "../program/builtin-prototype-keys.js";

// Not `readsGlobalThisObject`: whether a name is pristine depends on the names found here.
const topLevelThis = planTopLevelThis();

/** Whether `node` spells the global object: `globalThis`, or a Script's top-level `this`. */
function spellsGlobalObject(node: ts.Expression): boolean {
  const object = skipOuterExpressions(node);
  return (ts.isIdentifier(object) && object.text === "globalThis") || topLevelThis(object) === "script";
}

/** The literal keys `node` spells beside the global object. */
function keysBesideGlobalObject(node: ts.Node): readonly string[] {
  const operands =
    ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword
      ? [node.left, node.right]
      : ts.isCallExpression(node)
        ? node.arguments
        : [];
  if (!operands.some(spellsGlobalObject)) return [];
  return operands.map(skipOuterExpressions).flatMap((key) => (ts.isStringLiteralLike(key) ? [key.text] : []));
}

export function globalNamesByKey(sourceFiles: readonly ts.SourceFile[]): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    for (const key of keysBesideGlobalObject(node)) if (HELD_GLOBAL_NAMES.has(key)) names.add(key);
    ts.forEachChild(node, visit);
  };
  for (const source of sourceFiles)
    if (source.text.includes("this") || source.text.includes("globalThis") || source.text.includes("\\")) visit(source);
  return names;
}
