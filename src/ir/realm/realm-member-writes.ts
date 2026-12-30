// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7350, review RV-PR7549) The keys code may store or define on an object that can be a realm object: the write half
 * of `foldsBuiltinMember` (`builtin-global-binding.ts`). A realm object is reachable without spelling its name
 * (`(1).constructor`, `X.prototype.constructor`, `this` in a method `X` inherits, a re-export), so the question is
 * asked of every write in the program, by key: `X.k` keeps the built-in's value while no write that may reach `X`
 * names `k`. A write reaches no realm object when its receiver is a fresh value (a literal, a function or class
 * expression, what `Object.create(…)`, `new Array(…)` or `new` of a typed array answers while that is the built-in) or a
 * name that only ever holds one.
 * A key writer can also be called without spelling its name, once its value is read out of a descriptor or a values
 * list; such a read counts as a write of every key on its operand. (#7628) A read by key (`Object["define" + p]`, a
 * computed pattern key) counts as a mention of every writer name its key may evaluate to (`key-values.ts`): it writes
 * nothing when the key's values are known and name no writer.
 */
import { ts } from "../../ts-api.js";
import { mayReadGlobalBindingWriter } from "../../shared/intrinsic-prototype-writes.js";
import {
  isLogicalAssignmentTarget,
  isStoreTarget,
  occurrenceIsWriteTarget,
  outermostParenthesized,
  skipOuterExpressions,
  storedValue,
} from "../../shared/binding-writes.js";
import { returnedExpressions } from "../functions/function-body-shape.js";
import { TYPED_ARRAY_CONSTRUCTORS } from "../program/builtin-prototype-keys.js";
import { numberMathCallee } from "./math-method-table.js";
import { numberKeys } from "./number-names.js";
import { isStaticElement } from "../../shared/class-syntax.js";
import {
  exactKey,
  keyValues,
  ONE_SOME_NUMBER,
  union,
  widen,
  type BuiltinKnowledge,
  type KeyValue,
  type KeyValues,
  type NameKnowledge,
} from "../objects/key-values.js";

/** (#8812) Whether `node` is the object of a member written or deleted there (`Object.extend = f`, `(Math).pow = f`). */
export function writesMember(node: ts.Identifier): boolean {
  const use = outermostParenthesized(node);
  const access = use.parent;
  return (
    (ts.isPropertyAccessExpression(access) || ts.isElementAccessExpression(access)) &&
    access.expression === use &&
    occurrenceIsWriteTarget(access)
  );
}

/** One store or definition: its receiver, its key and its value, each `undefined` where the source does not spell it. */
interface MemberStore {
  readonly receiver: ts.Expression | undefined;
  readonly key: string | undefined;
  /** The key of `o[k] = v`. */
  readonly computedStoreKey?: ts.Expression;
  readonly value?: ts.Expression;
}

/** A write `memberWrites` finds: a store, a read by key (its key expression), or a mention that may replace a prototype. */
export type MemberWrite = MemberStore | { readonly computedKey: ts.Expression } | { readonly replacesPrototype: true };

/**
 * One binding or assignment of a name (`builtin-global-binding.ts`'s `bindingFacts`): a function or class name
 * (`fresh`, with the function), one of some values (#8968: what every call passes for a parameter), a variable's
 * initializer, the value an assignment stores, or a binding that may hold any value.
 */
export type NameBinding =
  | { readonly kind: "fresh"; readonly fn?: ts.FunctionDeclaration | ts.FunctionExpression }
  | { readonly kind: "values"; readonly values: readonly ts.Expression[] }
  | { readonly kind: "initializer"; readonly value: ts.Expression }
  | { readonly kind: "assigned"; readonly value: ts.Expression }
  | { readonly kind: "any" };

/** (#8968) The names that replace a prototype: an array then inherits a key the source stores nowhere. */
const PROTOTYPE_WRITERS: ReadonlySet<string> = new Set(["setPrototypeOf", "__proto__"]);

/** A write of every key on any object. */
const EVERY_KEY: MemberStore = { receiver: undefined, key: undefined };

/**
 * The calls that store or define keys on an operand, by member name: the `target` operand (`"receiver"`: the
 * member's object), and the `key` operand or the first operand whose own keys are stored (`keysFrom`). §20.1.2.1
 * `Object.assign`, .3 `defineProperties`, .4 `defineProperty` (and §28.1.3 `Reflect.defineProperty`), Annex B.2.2.2-3.
 * Beside them the calls that hand out the values of the `target` operand's keys: §20.1.2.8 / .9
 * `getOwnPropertyDescriptor(s)`, .5 `entries`, .23 `values`. A key writer read this way is called without its name,
 * so the read counts as a write of every key on its operand: a fresh object holds a key writer only by a write that
 * spells the writer or writes every key itself. A descriptor read by an exact key (`readKey`) hands out that key's
 * value only, which is a key writer only under the writer's own name (a counted mention) or where a write of every
 * key put one. `getOwnPropertyNames` and `keys` hand out names, which reach a value through a computed read (counted:
 * a name read back has an unknown key), a descriptor read or `Reflect`.
 * Every spelling of a member name counts, a declaration's or a string's too: an intended over-approximation.
 */
type KeyWriter =
  | { readonly target: number | "receiver"; readonly key: number }
  | { readonly target: number; readonly keysFrom: number }
  | { readonly target: number; readonly readKey: number }
  | { readonly target: number };
const KEY_WRITERS: ReadonlyMap<string, KeyWriter> = new Map<string, KeyWriter>([
  ["defineProperty", { target: 0, key: 1 }],
  ["defineProperties", { target: 0, keysFrom: 1 }],
  ["assign", { target: 0, keysFrom: 1 }],
  ["__defineGetter__", { target: "receiver", key: 0 }],
  ["__defineSetter__", { target: "receiver", key: 0 }],
  ["getOwnPropertyDescriptor", { target: 0, readKey: 1 }],
  ["getOwnPropertyDescriptors", { target: 0 }],
  ["entries", { target: 0 }],
  ["values", { target: 0 }],
]);

/** The names whose mention writes every key, unless it is a key writer's call: `KEY_WRITERS` and `Reflect`. */
const isWriterName = (name: string): boolean => name === "Reflect" || KEY_WRITERS.has(name);

/**
 * The built-in that makes a fresh value: `create` for an `Object.create(…)` result, the constructor for
 * `new Uint8Array(…)`. The value is fresh while that name means the built-in. None makes a literal, `void`, a function
 * or class expression.
 */
type Maker = string | undefined;
const CREATE = "create";

/** The maker of the fresh object or primitive `value`, or no answer when it may be any value. */
function makerOf(value: ts.Expression): { readonly maker: Maker } | undefined {
  if (isFreshValue(value)) return { maker: undefined };
  if (objectCreateCallee(value)) return { maker: CREATE };
  const node = skipOuterExpressions(value);
  const maker = ts.isNewExpression(node) && ts.isIdentifier(node.expression) ? node.expression.text : "";
  return FRESH_CONSTRUCTORS.has(maker) ? { maker } : undefined;
}

const TYPED_ARRAYS: ReadonlySet<string> = new Set(TYPED_ARRAY_CONSTRUCTORS);
/** Built-in constructors whose `new` always answers an object of its own, and which programs write to by key. */
const FRESH_CONSTRUCTORS: ReadonlySet<string> = new Set(["Array", ...TYPED_ARRAYS]);
const MAKERS: readonly string[] = [CREATE, ...FRESH_CONSTRUCTORS];

/** The `Object` of `value` when it is an `Object.create(…)` call. */
export function objectCreateCallee(value: ts.Expression): ts.Identifier | undefined {
  const node = skipOuterExpressions(value);
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  const { expression: object, name } = node.expression;
  return name.text === "create" && ts.isIdentifier(object) && object.text === "Object" ? object : undefined;
}

/** `value` evaluates to a fresh object or a primitive: a literal, `void`, a function or class expression. */
function isFreshValue(value: ts.Expression): boolean {
  const node = skipOuterExpressions(value);
  switch (node.kind) {
    case ts.SyntaxKind.ObjectLiteralExpression:
    case ts.SyntaxKind.ArrayLiteralExpression:
    case ts.SyntaxKind.FunctionExpression:
    case ts.SyntaxKind.ArrowFunction:
    case ts.SyntaxKind.ClassExpression:
    case ts.SyntaxKind.RegularExpressionLiteral:
    case ts.SyntaxKind.StringLiteral:
    case ts.SyntaxKind.NumericLiteral:
    case ts.SyntaxKind.BigIntLiteral:
    case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
    case ts.SyntaxKind.TemplateExpression:
    case ts.SyntaxKind.TrueKeyword:
    case ts.SyntaxKind.FalseKeyword:
    case ts.SyntaxKind.NullKeyword:
    case ts.SyntaxKind.VoidExpression:
      return true;
    default:
      return false;
  }
}

/** The key a property name defines, `undefined` where the source does not spell it. */
const definedKey = (name: ts.PropertyName): string | undefined =>
  ts.isComputedPropertyName(name) ? exactKey(keyValues(name.expression)) : name.text;

/**
 * The name of a field `node` defines on `this` where that may be a realm object: a derived class's, whose parent
 * constructor may return any object (§13.3.7.1 SuperCall step 9). A base class's `this` and the class itself, which
 * holds a static field, are fresh.
 */
function fieldOfAnyObject(node: ts.Node): ts.PropertyName | undefined {
  if (!ts.isPropertyDeclaration(node) || ts.isPrivateIdentifier(node.name)) return undefined;
  if (isStaticElement(node)) return undefined;
  const derived = node.parent.heritageClauses?.some(({ token }) => token === ts.SyntaxKind.ExtendsKeyword);
  return derived ? node.name : undefined;
}

/**
 * The writes of a key writer's call `call` (`KEY_WRITERS`), whose member is `member`. A call without its target
 * operand throws before it writes or reads (§20.1.2.4 step 1; an iterator's `values()` / `entries()` reads its
 * receiver's elements, which hold a key writer only by a counted write); a missing key operand is the key
 * `"undefined"`; an operand at or after a spread is not spelled.
 */
function keyWriterWrites(
  writer: KeyWriter,
  member: ts.PropertyAccessExpression,
  call: ts.CallExpression,
  write: (write: MemberWrite) => void,
): void {
  const operands = call.arguments;
  const spread = operands.findIndex(ts.isSpreadElement);
  const spelled = spread < 0 ? operands.length : spread;
  if (spread < 0 && writer.target !== "receiver" && writer.target >= operands.length) return;
  const receiver =
    writer.target === "receiver" ? member.expression : writer.target < spelled ? operands[writer.target] : undefined;
  const keyAt = (index: number): string | undefined =>
    index < spelled ? exactKey(keyValues(operands[index])) : spread < 0 ? "undefined" : undefined;
  if ("key" in writer) {
    write({ receiver, key: keyAt(writer.key) });
    return;
  }
  if ("readKey" in writer && keyAt(writer.readKey) !== undefined) return;
  if (spread >= 0 || !("keysFrom" in writer)) {
    write({ receiver, key: undefined });
    return;
  }
  for (const operand of operands.slice(writer.keysFrom)) {
    const source = skipOuterExpressions(operand);
    if (!ts.isObjectLiteralExpression(source)) {
      if (!isFreshValue(source)) write({ receiver, key: undefined });
      continue;
    }
    for (const { name } of source.properties)
      write({ receiver, key: name === undefined ? undefined : definedKey(name) });
  }
}

/** A computed key of a destructuring pattern: a binding element's, or a property's of an assignment pattern. */
function isPatternKey(name: ts.ComputedPropertyName): boolean {
  const property = name.parent;
  return (
    ts.isBindingElement(property) ||
    (ts.isPropertyAssignment(property) && property.name === name && isStoreTarget(property.parent))
  );
}

/**
 * The key of a read by key: an element access that is no store target, or a pattern's computed key. `isStoreTarget`
 * is exact where `occurrenceIsWriteTarget` is conservative: a default (`var {g = o[k]} = p`) is read, not stored, so
 * it must count as a read; the store arm may count it as a store as well. The target of `||=`, `&&=` or `??=` is a
 * read too: `o[k] ||= v` evaluates to `o[k]` when it holds a value (a writer).
 */
export function computedReadKey(node: ts.Node): ts.Expression | undefined {
  if (ts.isElementAccessExpression(node))
    return isStoreTarget(node) && !isLogicalAssignmentTarget(node) ? undefined : node.argumentExpression;
  return ts.isComputedPropertyName(node) && isPatternKey(node) ? node.expression : undefined;
}

/**
 * (#8968) `node` names a variable or reads one, and no member: `values` in `const values = …` and `values[0]`. It holds
 * a key writer only where the program mentions that as a member, a pattern's name or a string. `Reflect` is a global.
 */
function isOwnBinding(node: ts.Identifier | ts.StringLiteralLike): boolean {
  if (!ts.isIdentifier(node) || node.text === "Reflect") return false;
  const user = node.parent;
  if (ts.isVariableDeclaration(user) || ts.isParameter(user)) return true;
  if (ts.isElementAccessExpression(user)) return user.expression === node;
  return ts.isPropertyAccessExpression(user) && user.expression === node;
}

/**
 * The writes `node` makes: a store target `o.k` / `o["k"]` (an assignment, compound, `++` / `--`, `delete`,
 * destructuring or for-in / for-of target); (#8832) a field of a derived class; a key writer called as a member
 * (`o.defineProperty(t, "k", d)`), whose keys are its operands' exact ones (`exactKey`); as a write of any key on any
 * object, a key writer's other mention (`var d = Object.defineProperty`, `o["assign"]`, `.call`), a `with` statement and
 * any spelling of `Reflect`; a read by key (`o["define" + p]`, `var {[k]: d} = o`), weighed once the program's names are
 * known ({@link realmMemberFacts}); and (#8968) any mention of a {@link PROTOTYPE_WRITERS} name.
 */
export function memberWrites(node: ts.Node, write: (write: MemberWrite) => void): void {
  const computedKey = computedReadKey(node);
  if (computedKey) write({ computedKey });
  if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && PROTOTYPE_WRITERS.has(node.text))
    write({ replacesPrototype: true });
  const field = fieldOfAnyObject(node);
  if (field) write({ receiver: undefined, key: definedKey(field) });
  if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && occurrenceIsWriteTarget(node))
    write({
      receiver: node.expression,
      key: ts.isPropertyAccessExpression(node) ? node.name.text : exactKey(keyValues(node.argumentExpression)),
      computedStoreKey: ts.isElementAccessExpression(node) ? node.argumentExpression : undefined,
      value: storedValue(node),
    });
  else if (ts.isWithStatement(node)) write(EVERY_KEY);
  else if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && isWriterName(node.text) && !isOwnBinding(node)) {
    const writer = KEY_WRITERS.get(node.text);
    const member = node.parent;
    const call = member.parent;
    if (
      writer !== undefined &&
      ts.isPropertyAccessExpression(member) &&
      member.name === node &&
      ts.isCallExpression(call) &&
      call.expression === member
    )
      keyWriterWrites(writer, member, call, write);
    else write(EVERY_KEY);
  }
}

/**
 * No identifier: what a typed array holds beside its elements, under the key `undefined` (`X[k]` with a missing `k`). An
 * element takes only a number, so a store counts as one of that property unless its key is a number (`numberKeys`).
 */
const MISSING_ELEMENT = "";

/** A candidate of {@link nameKeyValues}: a name the stores of which hold its `values`, or the functions' `results`. */
interface StoredName {
  readonly name: string;
  readonly holds: "values" | "results";
  readonly values: readonly ts.Expression[];
}

/** The values a call of the function `binding` gives its name may answer, or `undefined` for any value. */
function returnedValues(binding: NameBinding): readonly ts.Expression[] | undefined {
  if (binding.kind === "fresh") return binding.fn && returnedExpressions(binding.fn);
  const value = binding.kind === "initializer" ? skipOuterExpressions(binding.value) : undefined;
  return value && (ts.isFunctionExpression(value) || ts.isArrowFunction(value))
    ? returnedExpressions(value)
    : undefined;
}

/** The candidate `name` with its `bindings` is, or `undefined` when one of them may hold any value. */
function storedName(name: string, bindings: readonly NameBinding[]): StoredName | undefined {
  const returned = bindings.flatMap((binding) => {
    const values = returnedValues(binding);
    return values ? [values] : [];
  });
  if (returned.length === bindings.length) return { name, holds: "results", values: returned.flat() };
  if (bindings.some(({ kind }) => kind === "fresh" || kind === "any")) return undefined;
  const values = bindings.flatMap((binding) =>
    "value" in binding ? [binding.value] : "values" in binding ? binding.values : [],
  );
  return { name, holds: "values", values };
}

/**
 * The key values of every name, or of its calls where it only ever holds functions of the program, as the least fixed
 * point over the values its bindings store or its functions return. A name is known only when every binding of it is a
 * function, or every one spells its values, and `rebound` (the keys a reaching write names, so the
 * global object's property of that name) does not hold it; any other name, or a name with no binding, is any value.
 * Each set only grows and is bounded (`widen`, `union`'s cap), so a worklist settles: evaluating a name records it as
 * a reader of every name it looks up, and a name whose set changes queues exactly its readers again.
 */
export function nameKeyValues(
  bindings: ReadonlyMap<string, readonly NameBinding[]>,
  rebound: ReadonlySet<string>,
  builtins: BuiltinKnowledge = {},
): NameKnowledge {
  const known = { values: new Map<string, KeyValues>(), results: new Map<string, KeyValues>() };
  const namesFrom = (read: (from: ReadonlyMap<string, KeyValues>, name: string) => KeyValues): NameKnowledge => ({
    ...builtins,
    values: (name) => (builtins.isGlobal?.(name) ? undefined : read(known.values, name.text)),
    results: (name) => (builtins.isGlobal?.(name) ? undefined : read(known.results, name.text)),
    elements: () => union(ONE_SOME_NUMBER, read(known.values, MISSING_ELEMENT)),
  });
  const queue = new Set<StoredName>();
  for (const [name, records] of bindings) {
    const stored = rebound.has(name) ? undefined : storedName(name, records);
    if (!stored) continue;
    known[stored.holds].set(name, new Set<KeyValue>());
    queue.add(stored);
  }
  const readers = new Map<string, Set<StoredName>>();
  for (const stored of queue) {
    queue.delete(stored);
    const current = known[stored.holds];
    const before = current.get(stored.name);
    if (before === undefined) continue;
    const names = namesFrom((from, name) => {
      readers.set(name, (readers.get(name) ?? new Set<StoredName>()).add(stored));
      return from.get(name);
    });
    let after: KeyValues = new Set<KeyValue>();
    for (const value of stored.values) {
      after = union(after, widen(keyValues(value, names)));
      if (after === undefined) break;
    }
    if (after !== undefined && after.size === before.size) continue;
    current.set(stored.name, after);
    readers.get(stored.name)?.forEach((reader) => queue.add(reader));
  }
  return namesFrom((from, name) => from.get(name));
}

const namesWriter = (value: KeyValue): boolean => typeof value === "string" && isWriterName(value);
const namesPrototypeWriter = (value: KeyValue): boolean => typeof value === "string" && PROTOTYPE_WRITERS.has(value);

interface RealmMemberFacts extends ComputedReadFacts {
  /** Reaching stores before computed reads widen the set to include calls to unknown writers. */
  readonly storeKeys?: ReadonlySet<string>;
  /** (#8890) An array that a constructor made is written by a key the source does not spell. */
  readonly writesArraysByKey: boolean;
}

interface ComputedReadFacts {
  readonly writtenKeys: ReadonlySet<string> | undefined;
  readonly ambiguousGlobalReads: boolean;
  /** (#8496) The values of every read key that is no string literal, `undefined` for any value. */
  readonly unspelledReadKeys: KeyValues;
}

const unknownWrites = (unspelledReadKeys: KeyValues): ComputedReadFacts => ({
  writtenKeys: undefined,
  ambiguousGlobalReads: true,
  unspelledReadKeys,
});

/** What `stores` store, or `undefined` where the source does not spell one. */
function storedValues(stores: readonly MemberStore[]): readonly ts.Expression[] | undefined {
  const values = stores.flatMap(({ value }) => value ?? []);
  return values.length === stores.length ? values : undefined;
}

/** A computed read must have known values that name neither an unseen writer nor a reflective global route. */
function computedReadFacts(
  keys: readonly ts.Expression[],
  bindings: ReadonlyMap<string, readonly NameBinding[]>,
  writtenKeys: ReadonlySet<string>,
  isTypedArray: (name: ts.Identifier) => boolean,
  missingElements: readonly ts.Expression[] | undefined,
): ComputedReadFacts {
  // Not circular: up to the first read that answers a key writer only `writtenKeys` are written, so `Math` is the
  // built-in there, and what it answers names no writer.
  const isMathMethod = (node: ts.Expression): boolean => {
    const callee = numberMathCallee(node);
    return callee !== undefined && !bindings.has("Math") && !writtenKeys.has("Math") && !writtenKeys.has(callee.method);
  };
  const missing: NameBinding = missingElements ? { kind: "values", values: missingElements } : { kind: "any" };
  const names = nameKeyValues(new Map([...bindings, [MISSING_ELEMENT, [missing]]]), writtenKeys, {
    isTypedArray,
    isMathMethod,
  });
  const readKeys = readKeyValues(keys, names);
  const unspelledReadKeys = readKeyValues(keys.filter(isUnspelledKey), names);
  const mayBeWriter =
    [...(readKeys ?? [])].some(namesWriter) || [...(unspelledReadKeys ?? [])].some(namesPrototypeWriter);
  if (readKeys === undefined || mayBeWriter) return unknownWrites(unspelledReadKeys);
  const ambiguousGlobalReads = [...readKeys].some(
    (value) => typeof value === "string" && mayReadGlobalBindingWriter(value),
  );
  return { writtenKeys, ambiguousGlobalReads, unspelledReadKeys };
}

const isUnspelledKey = (key: ts.Expression): boolean => !ts.isStringLiteralLike(skipOuterExpressions(key));

/** The values the key expressions `keys` may evaluate to, `undefined` where one may be any value. */
function readKeyValues(keys: readonly ts.Expression[], names?: NameKnowledge): KeyValues {
  const all = new Set<KeyValue>();
  for (const key of keys) {
    const values = keyValues(key, names);
    if (values === undefined) return undefined;
    values.forEach((value) => all.add(value));
  }
  return all;
}

/**
 * The names every binding of which holds a fresh value, with the maker of each: a function or class name, or a variable
 * whose initializer is fresh.
 */
function freshNames(bindings: ReadonlyMap<string, readonly NameBinding[]>): Map<string, readonly Maker[]> {
  const fresh = new Map<string, readonly Maker[]>();
  for (const [name, records] of bindings) {
    const made = records.map((binding) =>
      binding.kind === "fresh"
        ? { maker: undefined }
        : binding.kind === "initializer"
          ? makerOf(binding.value)
          : undefined,
    );
    if (made.every((each) => each !== undefined))
      fresh.set(
        name,
        made.map(({ maker }) => maker),
      );
  }
  return fresh;
}

/**
 * The keys the writes of a program may write on a realm object, or `undefined` for every key. A write reaches no
 * realm object when its receiver is a fresh value, or a fresh name ({@link freshNames} of `bindings`) that no other
 * write may rebind: a top-level binding is a property of the global object, so a fresh name stays one only while
 * every write naming it as a key (or naming no key) reaches no realm object itself. What a built-in made is fresh
 * while its name means the built-in: no reaching write names it, the program binds no such constructor, and for
 * `Object.create` `createIsBuiltin` (every `Object` it is read off is pristine and never escapes). The largest such set
 * is found by dropping names and makers until none is written. Then the computed reads write nothing or every key ({@link computedReadFacts}, a name
 * those keys name being any value); they add no key, so the loop is not run again.
 */
export function realmMemberFacts(
  writes: readonly MemberWrite[],
  bindings: ReadonlyMap<string, readonly NameBinding[]>,
  createIsBuiltin: boolean,
): RealmMemberFacts {
  const stores = writes.filter((write): write is MemberStore => "receiver" in write);
  const computedKeys = writes.flatMap((write) => ("computedKey" in write ? [write.computedKey] : []));
  const fresh = freshNames(bindings);
  const makers = new Set(MAKERS.filter((name) => (name === CREATE ? createIsBuiltin : !bindings.has(name))));
  const makersOf = (receiver: ts.Expression): readonly Maker[] | undefined => {
    const node = skipOuterExpressions(receiver);
    const made = makerOf(node);
    return made ? [made.maker] : ts.isIdentifier(node) ? fresh.get(node.text) : undefined;
  };
  const isFresh = (receiver: ts.Expression): boolean =>
    makersOf(receiver)?.every((maker) => maker === undefined || makers.has(maker)) === true;
  const isTypedArray = ({ text }: ts.Identifier): boolean =>
    fresh.get(text)?.every((maker) => maker !== undefined && makers.has(maker) && TYPED_ARRAYS.has(maker)) === true;
  for (;;) {
    const reaching = stores.filter(({ receiver }) => receiver === undefined || !isFresh(receiver));
    const keys = new Set<string>();
    for (const { key } of reaching) {
      if (key === undefined)
        return { ...unknownWrites(readKeyValues(computedKeys.filter(isUnspelledKey))), writesArraysByKey: true };
      keys.add(key);
    }
    const rebound = [...fresh.keys()].filter((name) => keys.has(name));
    const replaced = [...makers].filter((name) => keys.has(name));
    if (rebound.length === 0 && replaced.length === 0) {
      const writesArraysByKey = stores.some(
        ({ receiver, key }) =>
          key === undefined && makersOf(receiver!)!.some((maker) => maker !== undefined && maker !== CREATE),
      );
      const isNumberKey = numberKeys(bindings);
      const mayStoreMissing = ({ receiver, key, computedStoreKey }: MemberStore): boolean =>
        (key === "undefined" || (key === undefined && !(computedStoreKey && isNumberKey(computedStoreKey)))) &&
        receiver !== undefined &&
        makersOf(receiver)?.some((maker) => maker !== undefined && TYPED_ARRAYS.has(maker)) === true;
      const inheritsUnseen =
        keys.has("undefined") ||
        writes.some((write) => "replacesPrototype" in write || ("key" in write && write.key === "__proto__"));
      const missing = inheritsUnseen ? undefined : storedValues(stores.filter(mayStoreMissing));
      return {
        ...computedReadFacts(computedKeys, bindings, keys, isTypedArray, missing),
        storeKeys: keys,
        writesArraysByKey,
      };
    }
    rebound.forEach((name) => fresh.delete(name));
    replaced.forEach((name) => makers.delete(name));
  }
}
