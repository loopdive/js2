// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8805) The built-in methods a Prepared program may reach under a name it builds, or (#8983) out of a key list. `primordials.js` of Node and Deno
 * copies `Object.freeze` to `primordials.ObjectFreeze` in a loop over `Reflect.ownKeys(Object)`: no source text spells
 * `freeze`, but a use of the copy spells it behind a prefix. A copy this misses (`primordials[k]`) gives no wrong
 * answer: the realm's built-in caller aborts by name on a built-in the program does not hold.
 */
import { PARAMETERLESS_COLLECTION_METHODS } from "../../shared/contracts/keyed-collections.js";
import { ts } from "../../ts-api.js";
import { isAssignmentPatternPart } from "../bindings/destructuring-pattern-shape.js";
import {
  isNativeStringStatic,
  isRealmCatalogKey,
  realmConstructorId,
  VALUE_BUILTIN_NAMES,
} from "../program/builtin-prototype-keys.js";

/** Whether the realm can hold the method `name` as a value. */
const isHoldableMethod = (name: string): boolean => VALUE_BUILTIN_NAMES.has(name) || isNativeStringStatic(name);

/**
 * The longest method name `text` ends in after its first word, its first letter as spelled (`UTC`) or in lower case.
 * `$freeze` spells none: the harness of test262 marks its own functions so (`assert._toString`).
 */
function prefixedMethodName(text: string): string | undefined {
  const words = text.split(/(?=[A-Z])/);
  for (let start = 1; start < words.length; start++) {
    const spelled = words.slice(start).join("");
    for (const name of [spelled, spelled[0]!.toLowerCase() + spelled.slice(1)]) if (isHoldableMethod(name)) return name;
  }
  return undefined;
}

/** A built-in's own name (`ownKeys`, `getPrototypeOf`, `WeakMap`) spells no other. */
const isBuiltinName = (text: string): boolean =>
  isHoldableMethod(text) || isRealmCatalogKey(text, () => true) || realmConstructorId(text) !== undefined;

/** Whether `node` can name a property to read: a word as a string, a member, a key of an object pattern. */
function namesProperty(node: ts.Node): node is ts.Identifier | ts.StringLiteralLike {
  if (ts.isStringLiteralLike(node)) return /^\w+$/.test(node.text);
  if (!ts.isIdentifier(node)) return false;
  const { parent } = node;
  if (ts.isBindingElement(parent))
    return ts.isObjectBindingPattern(parent.parent) && (parent.propertyName ?? parent.name) === node;
  if (ts.isShorthandPropertyAssignment(parent) || ts.isPropertyAssignment(parent))
    return parent.name === node && isAssignmentPatternPart(parent.parent);
  return ts.isPropertyAccessExpression(parent) && parent.name === node;
}

/**
 * The methods a program that lists own keys may call without spelling their names: those whose names `sourceFiles`
 * spell behind a prefix as the name of a property, and (#8983) where it `readsCollectionPrototype`, the
 * methods of Map and Set without parameters. `makeSafe` of Node and Deno calls each of these to find the ones that return an iterator.
 */
export function listedBuiltinNames(
  sourceFiles: readonly ts.SourceFile[],
  readsCollectionPrototype: boolean,
): ReadonlySet<string> {
  const names = new Set<string>(readsCollectionPrototype ? PARAMETERLESS_COLLECTION_METHODS : []);
  const visit = (node: ts.Node): void => {
    const name = namesProperty(node) && !isBuiltinName(node.text) ? prefixedMethodName(node.text) : undefined;
    if (name !== undefined) names.add(name);
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  return names;
}
