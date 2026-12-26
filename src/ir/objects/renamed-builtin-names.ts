// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The built-in methods a Prepared program may reach with no text that spells their names. (#8805) `primordials.js` of
 * Node and Deno copies `Object.freeze` to `primordials.ObjectFreeze` in a loop over `Reflect.ownKeys(Object)`: a use
 * of the copy spells the name behind a prefix. (#8976) Node's `makeSafe` calls what a descriptor holds. (#9344) dayjs
 * joins `"set" + "Month"`. A method this misses (`primordials[k]`) gives no wrong answer: the realm's built-in caller
 * aborts by name on a built-in the program does not hold. (#9730) A method has a second name (`trimLeft`).
 */
import { METHOD_ALIASES } from "../../shared/contracts/realm-method.js";
import { outermostParenthesized } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { takenPropertyName } from "../bindings/destructuring-pattern-shape.js";
import {
  COLLECTION_MEMBER_NAMES,
  isNativeStringStatic,
  isRealmCatalogKey,
  realmConstructorId,
  VALUE_BUILTIN_NAMES,
} from "../program/builtin-prototype-keys.js";

const WORD_START = /(?=[A-Z])/;

/** Whether the realm can hold the method `name` as a value. */
const isHoldableMethod = (name: string): boolean => VALUE_BUILTIN_NAMES.has(name) || isNativeStringStatic(name);

/**
 * The longest method name `text` ends in after its first word, its first letter as spelled (`UTC`) or in lower case.
 * `$freeze` spells none: the harness of test262 marks its own functions so (`assert._toString`).
 */
function prefixedMethodName(text: string): string | undefined {
  const words = text.split(WORD_START);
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
  return (ts.isPropertyAccessExpression(parent) ? parent.name : takenPropertyName(parent)) === node;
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

/** Whether `node` is a text that more text follows: the head of a template, or an operand of a `+`. */
function startsJoinedText(node: ts.StringLiteralLike | ts.TemplateLiteralLikeNode): boolean {
  if (!ts.isStringLiteralLike(node)) return ts.isTemplateHead(node);
  const { parent } = outermostParenthesized(node);
  return ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.PlusToken;
}

const SECOND_NAMES = Object.values(METHOD_ALIASES).flatMap(Object.entries<string>);

/**
 * (#9344) The methods whose names `sourceFiles` join from a first and a last text: `date["set" + utc + unit]`
 * with a `"Month"` somewhere reaches `setMonth` and `setUTCMonth`. A name joined otherwise aborts by name, like any
 * the program does not hold. (#9730) And those whose second name they spell as a text (`"a"["trimLeft"]`): the
 * prototype's property of that name is the method itself.
 */
function joinedBuiltinNames(sourceFiles: readonly ts.SourceFile[]): readonly string[] {
  const joined = new Set<string>();
  const texts = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      texts.add(node.text);
      if (startsJoinedText(node)) joined.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  return [...VALUE_BUILTIN_NAMES].filter((name) => {
    if (SECOND_NAMES.some(([alias, target]) => target === name && texts.has(alias))) return true;
    const words = name.split(WORD_START);
    const first = words.findIndex((_, last) => joined.has(words.slice(0, last + 1).join("")));
    return first >= 0 && words.some((_, start) => start > first && texts.has(words.slice(start).join("")));
  });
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
function usesUnspelledMethods(sourceFiles: readonly ts.SourceFile[]): boolean {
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

/**
 * The names of the methods a program may read as values with no text that spells them: one it joins or has under a
 * second name, and, where it lists the own keys of an object, one it may have copied under a name of its own or reach
 * through a descriptor.
 */
export function unspelledBuiltinNames(
  sourceFiles: readonly ts.SourceFile[],
  listsOwnKeys: boolean,
  holdsCollections: boolean,
): ReadonlySet<string> {
  const names = new Set(joinedBuiltinNames(sourceFiles));
  if (!listsOwnKeys) return names;
  const reached = holdsCollections && usesUnspelledMethods(sourceFiles) ? COLLECTION_MEMBER_NAMES : [];
  for (const name of [...renamedBuiltinNames(sourceFiles), ...reached]) names.add(name);
  return names;
}
