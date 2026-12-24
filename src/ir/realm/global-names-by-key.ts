// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8679) The built-in globals a program may reach as properties of the global object by a name it spells beside that
 * object: `verify(this, "Map")`, `Object.getOwnPropertyDescriptor(globalThis, "Map")`, (#8897) or as its
 * member (`globalThis.parseInt = f`, `this.Map`). A presence test (`"Map" in this`) stores none, since it needs no
 * value: (#8414) the object's key table answers it. Nor does a name in the body of a `with (globalThis)`: it aborts.
 *
 * The realm stores exactly these on its global object. The set decides coverage, not correctness: a name it misses (an
 * assigned alias of the object, a composed name) is not stored, so an access of it still aborts by name. Which of them a
 * bare reference reads from the object is `builtin-global-binding.ts`'s answer.
 * (#8897) `script-function-properties.ts` asks the same scan for the Script's own functions.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { planTopLevelThis } from "../functions/this-binding.js";
import { literalFieldName } from "../objects/literal-field-name.js";
import { HELD_GLOBALS } from "../program/builtin-prototype-keys.js";

// Not `readsGlobalThisObject`: whether a name is pristine depends on the names found here.
const topLevelThis = planTopLevelThis();

/** Whether `node` spells the global object: `globalThis`, or a Script's top-level `this`. */
export function spellsGlobalObject(node: ts.Expression): boolean {
  const object = skipOuterExpressions(node);
  return (ts.isIdentifier(object) && object.text === "globalThis") || topLevelThis(object) === "script";
}

/** A name spelled beside the expressions `objects`, any of which may be the global object. */
interface SpelledName {
  readonly name: string;
  readonly objects: readonly ts.Expression[];
}

/** The names of `eligible` that `node` spells beside an object: a call's literal arguments, or a member. */
function spelledNames(node: ts.Node, eligible: (name: string) => boolean): readonly SpelledName[] {
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    const name = literalFieldName(node);
    return name !== undefined && eligible(name) ? [{ name, objects: [node.expression] }] : [];
  }
  if (!ts.isCallExpression(node)) return [];
  return node.arguments
    .map(skipOuterExpressions)
    .flatMap((key) =>
      ts.isStringLiteralLike(key) && eligible(key.text) ? [{ name: key.text, objects: node.arguments }] : [],
    );
}

/** The names of `eligible` the sources spell beside the global object. */
export function namesBesideGlobalObject(
  sourceFiles: readonly ts.SourceFile[],
  eligible: (name: string) => boolean,
): ReadonlySet<string> {
  const spelled: SpelledName[] = [];
  // (#8897) The names a declaration binds to the object: `var g = this`.
  const aliases = new Set<string>();
  const visit = (node: ts.Node): void => {
    spelled.push(...spelledNames(node, eligible));
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
      if (spellsGlobalObject(node.initializer)) aliases.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  for (const source of sourceFiles)
    if (source.text.includes("this") || source.text.includes("globalThis") || source.text.includes("\\")) visit(source);
  const isGlobalObject = (node: ts.Expression): boolean => {
    const object = skipOuterExpressions(node);
    return spellsGlobalObject(object) || (ts.isIdentifier(object) && aliases.has(object.text));
  };
  return new Set(spelled.filter(({ objects }) => objects.some(isGlobalObject)).map(({ name }) => name));
}

export const globalNamesByKey = (sourceFiles: readonly ts.SourceFile[]): ReadonlySet<string> =>
  namesBesideGlobalObject(sourceFiles, (name) => HELD_GLOBALS.has(name));
