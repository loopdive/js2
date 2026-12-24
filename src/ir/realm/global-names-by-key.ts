// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8679) The built-in globals a program may reach as properties of the global object by a name it spells beside that
 * object: `verify(this, "Map")`, `Object.getOwnPropertyDescriptor(globalThis, "Map")`. A member read (`globalThis.Map`)
 * stores none and aborts: a table of such reads would make the realm hold a family for each. Nor does a presence test
 * (`"Map" in this`), which needs no value: (#8414) the object's key table answers it.
 *
 * The realm stores exactly these on its global object. The set decides coverage, not correctness: a name it misses (an
 * assigned alias of the object, a composed name) is not stored, so an access of it still aborts by name. Which of them
 * a bare reference reads from the object is `builtin-global-binding.ts`'s answer.
 * (#8897) `script-function-properties.ts` asks the same scan for a Script's own functions.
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

/** The keys a node spells beside the expressions `objects`, any of which may be the global object. */
interface SpelledKeys {
  readonly keys: readonly string[];
  readonly objects: readonly ts.Expression[];
}

/** The literal arguments of a call, each beside the others: `verify(this, "Map")`. */
export const argumentKeys = (node: ts.Node): SpelledKeys | undefined =>
  ts.isCallExpression(node)
    ? {
        keys: node.arguments
          .map(skipOuterExpressions)
          .flatMap((key) => (ts.isStringLiteralLike(key) ? [key.text] : [])),
        objects: node.arguments,
      }
    : undefined;

/** The key of a member access: `globalThis.f`, `this["f"]`. */
export function memberKey(node: ts.Node): SpelledKeys | undefined {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return undefined;
  const key = literalFieldName(node);
  return key === undefined ? undefined : { keys: [key], objects: [node.expression] };
}

/** The names of `eligible` that the sources spell, by `rules`, beside the global object or (#8897) a `var g = this`. */
export function namesBesideGlobalObject(
  sourceFiles: readonly ts.SourceFile[],
  eligible: Pick<ReadonlySet<string>, "has">,
  ...rules: readonly ((node: ts.Node) => SpelledKeys | undefined)[]
): ReadonlySet<string> {
  const spelled: SpelledKeys[] = [];
  const aliases = new Set<string>();
  const visit = (node: ts.Node): void => {
    for (const rule of rules) {
      const { keys = [], objects = [] } = rule(node) ?? {};
      const names = keys.filter((key) => eligible.has(key));
      if (names.length > 0) spelled.push({ keys: names, objects });
    }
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
  return new Set(spelled.filter(({ objects }) => objects.some(isGlobalObject)).flatMap(({ keys }) => keys));
}

export const globalNamesByKey = (sourceFiles: readonly ts.SourceFile[]): ReadonlySet<string> =>
  namesBesideGlobalObject(sourceFiles, HELD_GLOBALS, argumentKeys);
