// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9366) Whether a program may obtain a built-in whose name its text does not spell, as `Math[name]` does. Such a
 * program needs every built-in of the realm.
 */
import { exactKey, keyValues } from "../ir/objects/key-values.js";
import { mayReadComputedKey } from "../ir/realm/builtin-global-binding.js";
import { NATIVE_REALM_CATALOG } from "../runtime/contracts/native-realm-catalog.js";
import { hasWithStatement } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";

/** What reads a property by a key that is a value, makes built-ins enumerable by such keys, or runs code from a text. */
const READS_BY_VALUE: ReadonlySet<string> = new Set([
  "Function",
  "Reflect",
  "__lookupGetter__",
  "__lookupSetter__",
  "defineProperties",
  "eval",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
]);

/**
 * The realm's functions are not enumerable, so what copies or lists an object's enumerable properties (`{ ...o }`,
 * `Object.values`) obtains none of them, unless the program makes one enumerable under a key it does not spell.
 */
export function namesBuiltinsAtRunTime(sources: readonly ts.SourceFile[], checker: ts.TypeChecker): boolean {
  const mayRead = mayReadComputedKey(checker, sources);
  const visit = (node: ts.Node): boolean =>
    ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
      (READS_BY_VALUE.has(node.text) || (node.text === "defineProperty" && !definesSpelledKey(node)))) ||
    (ts.forEachChild(node, visit) ?? false);
  return (
    NATIVE_REALM_CATALOG.intrinsics.some(({ properties }) =>
      properties.some(({ key }) => key.kind === "string" && mayRead(key.value)),
    ) || sources.some((source) => hasWithStatement(source) || visit(source))
  );
}

/** The identifiers in `sources`, and the strings, one of which may be a key: no word of a comment. */
export function spelledNames(sources: readonly ts.SourceFile[]): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) names.add(node.text);
    ts.forEachChild(node, visit);
  };
  sources.forEach(visit);
  return names;
}

/**
 * (#9595) Which globals a program may obtain: one that its text names, also inside of a string, and any where it runs code
 * from a text or takes properties of the global object by a value. A sloppy function's `this` may be that object.
 */
export function obtainableGlobals(
  sources: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
): (name: string) => boolean {
  const words = new Set(spelledNames(sources));
  let holdsGlobalObject = false;
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node))
      for (const word of node.text.split(/\W+/)) words.add(word);
    else if (node.kind === ts.SyntaxKind.ThisKeyword) holdsGlobalObject = true;
    ts.forEachChild(node, visit);
  };
  sources.forEach(visit);
  const takesAny =
    words.has("eval") ||
    words.has("Function") ||
    ((holdsGlobalObject ||= words.has("globalThis")) && [...READS_BY_VALUE].some((name) => words.has(name)));
  const mayRead = mayReadComputedKey(checker, sources);
  return (name) => takesAny || words.has(name) || (holdsGlobalObject && mayRead(name));
}

/** `Object.defineProperty(o, "k", …)` */
function definesSpelledKey({ parent }: ts.Node): boolean {
  const call = parent.parent;
  if (!ts.isPropertyAccessExpression(parent) || !ts.isCallExpression(call) || call.expression !== parent) return false;
  const [target, key] = call.arguments;
  return target !== undefined && !ts.isSpreadElement(target) && exactKey(keyValues(key)) !== undefined;
}
