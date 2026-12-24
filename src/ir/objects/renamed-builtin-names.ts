// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8805) The built-in methods a Prepared program may reach under a name it builds. `primordials.js` of Node and Deno
 * copies `Object.freeze` to `primordials.ObjectFreeze` in a loop over `Reflect.ownKeys(Object)`: no source text spells
 * `freeze`, but a use of the copy spells it behind a prefix. A copy this misses (`primordials[k]`) gives no wrong
 * answer: the realm's built-in caller aborts by name on a built-in the program does not hold.
 */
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

/** The methods whose names `sourceFiles` spell behind a prefix as the name of a property. */
export function renamedBuiltinNames(sourceFiles: readonly ts.SourceFile[]): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    const name = namesProperty(node) && !isBuiltinName(node.text) ? prefixedMethodName(node.text) : undefined;
    if (name !== undefined) names.add(name);
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  return names;
}

/** Whether `key` is spelled: a string, or a member (`Symbol.iterator`, `keys.a`), which is no key of a loop. */
const isSpelledKey = (key: ts.Expression): boolean => ts.isStringLiteralLike(key) || ts.isPropertyAccessExpression(key);

/** Whether `call` reads the property descriptor of a key it does not spell (Node: `ReflectGetOwnPropertyDescriptor`). */
function readsUnspelledDescriptor(call: ts.Expression | undefined): boolean {
  if (call === undefined || !ts.isCallExpression(call)) return false;
  const { expression } = call;
  const name = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
  const key = call.arguments[1];
  return (
    ts.isIdentifier(name) && /getOwnPropertyDescriptor$/i.test(name.text) && key !== undefined && !isSpelledKey(key)
  );
}

/**
 * (#8976) Whether `sourceFiles` call, or pass to a call, the `value` of a variable that holds such a descriptor: Node's
 * `makeSafe` calls each method of `Map.prototype` that takes no argument. Variables are told apart by name alone, so
 * one too many may count. A program that lists own keys and names a keyed collection then holds the collections'
 * methods; a call this misses, or of another built-in's method, aborts by name.
 */
export function usesUnspelledMethods(sourceFiles: readonly ts.SourceFile[]): boolean {
  const descriptors = new Set<string>();
  const used = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && readsUnspelledDescriptor(node.initializer))
      descriptors.add(node.name.text);
    if (ts.isPropertyAccessExpression(node) && node.name.text === "value" && ts.isIdentifier(node.expression)) {
      const method = ts.isPropertyAccessExpression(node.parent) ? node.parent : node;
      if (ts.isCallExpression(method.parent)) used.add(node.expression.text);
    }
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  return [...used].some((name) => descriptors.has(name));
}
