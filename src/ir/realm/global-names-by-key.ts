// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8679) The built-in globals a program may reach as properties of the global object by a name it spells beside that
 * object: `verify(this, "Map")`, `Object.getOwnPropertyDescriptor(globalThis, "Map")`. A member read (`globalThis.Map`)
 * stores none and aborts: a table of such reads would make the realm hold a family for each. Nor does a presence test
 * (`"Map" in this`), which needs no value: (#8414) the object's key table answers it.
 *
 * The realm stores exactly these on its global object. The set decides coverage, not correctness: a name it misses (an
 * alias of the object, a composed name) is not stored, so an access of it still stops at the object's named row
 * (`unmodelled:%GlobalObject%`, which names the object, not the key). Which of them a bare reference reads from the
 * object is `builtin-global-binding.ts`'s answer.
 *
 * (#8781) The other realms of a program that makes some are copies of its own, so its realm also stores the names
 * another realm's global object may be asked for.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { planTopLevelThis } from "../functions/this-binding.js";
import { HELD_GLOBALS } from "../program/builtin-prototype-keys.js";
import { makesRealms } from "./realm-entry.js";

// Not `readsGlobalThisObject`: whether a name is pristine depends on the names found here.
const topLevelThis = planTopLevelThis();

/** Whether `node` spells the global object: `globalThis`, or a Script's top-level `this`. */
function spellsGlobalObject(node: ts.Expression): boolean {
  const object = skipOuterExpressions(node);
  return (ts.isIdentifier(object) && object.text === "globalThis") || topLevelThis(object) === "script";
}

/** The literal keys `node`, a call, passes beside the global object. */
function keysBesideGlobalObject(node: ts.Node): readonly string[] {
  if (!ts.isCallExpression(node) || !node.arguments.some(spellsGlobalObject)) return [];
  return node.arguments.map(skipOuterExpressions).flatMap((key) => (ts.isStringLiteralLike(key) ? [key.text] : []));
}

/**
 * The names {@link keysBesideGlobalObject} finds (`byKey`), and (#8781) in a program that makes realms those it may
 * read off another realm's global object (`otherRealm`), an object it cannot tell from any other: every member name
 * read off something else than its own global object (`$262.createRealm().global.Map`). A composed name
 * (`other[TA.name]`) is missed, and its access stops at the other realm's `%GlobalObject%` row.
 */
export function globalNamesByKey(sourceFiles: readonly ts.SourceFile[]): {
  readonly byKey: ReadonlySet<string>;
  readonly otherRealm: ReadonlySet<string>;
} {
  const byKey = new Set<string>(),
    otherRealm = new Set<string>();
  const realms = makesRealms(sourceFiles);
  const visit = (node: ts.Node): void => {
    for (const key of keysBesideGlobalObject(node)) if (HELD_GLOBALS.has(key)) byKey.add(key);
    const member = realms && ts.isPropertyAccessExpression(node) ? node : undefined;
    if (member && HELD_GLOBALS.has(member.name.text) && !spellsGlobalObject(member.expression))
      otherRealm.add(member.name.text);
    ts.forEachChild(node, visit);
  };
  // A source that spells no global object passes no key beside it.
  const spellsSome = (source: ts.SourceFile) => source.text.includes("this") || source.text.includes("\\");
  for (const source of sourceFiles) if (realms || spellsSome(source)) visit(source);
  return { byKey, otherRealm };
}
