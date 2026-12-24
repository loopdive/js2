// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8679) The built-in globals a program may reach as properties of the global object by a name it spells beside that
 * object: `verify(this, "Map")`, `Object.getOwnPropertyDescriptor(globalThis, "Map")`, (#8897) or as a
 * member it writes (`globalThis.parseInt = f`). A member read (`globalThis.Map`) stores none and aborts: a table of such
 * reads would make the realm hold a family for each, and a program that writes some computed key would read every one of
 * them from the object, where `new Map()` has no plan. Nor does a presence test (`"Map" in this`), which needs no value:
 * (#8414) the object's key table answers it.
 *
 * The realm stores exactly these on its global object. The set decides coverage, not correctness: a name it misses (an
 * assigned alias of the object, a composed name) is not stored, so an access of it still aborts by name. Which of them a
 * bare reference reads from the object is `builtin-global-binding.ts`'s answer.
 * (#8897) `script-function-properties.ts` asks the same scan for the Script's own functions.
 */
import { occurrenceIsWriteTarget, skipOuterExpressions } from "../../shared/binding-writes.js";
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

/** Which names a scan looks for, and whether it takes a member the source only reads (`globalThis.f`). */
interface NameScan {
  readonly eligible: (name: string) => boolean;
  readonly readMembers: boolean;
}

/** The names `node` spells beside an object: a call's literal arguments, or a member. */
function spelledNames(node: ts.Node, { eligible, readMembers }: NameScan): readonly SpelledName[] {
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    const name = literalFieldName(node);
    return name !== undefined && eligible(name) && (readMembers || occurrenceIsWriteTarget(node))
      ? [{ name, objects: [node.expression] }]
      : [];
  }
  if (!ts.isCallExpression(node)) return [];
  return node.arguments
    .map(skipOuterExpressions)
    .flatMap((key) =>
      ts.isStringLiteralLike(key) && eligible(key.text) ? [{ name: key.text, objects: node.arguments }] : [],
    );
}

/** The names of `scan` the sources spell beside the global object. */
export function namesBesideGlobalObject(sourceFiles: readonly ts.SourceFile[], scan: NameScan): ReadonlySet<string> {
  const spelled: SpelledName[] = [];
  // (#8897) The names a declaration binds to the object: `var g = this`.
  const aliases = new Set<string>();
  const visit = (node: ts.Node): void => {
    spelled.push(...spelledNames(node, scan));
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
  namesBesideGlobalObject(sourceFiles, { eligible: (name) => HELD_GLOBALS.has(name), readMembers: false });
