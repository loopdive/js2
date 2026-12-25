// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  ITERATOR_HELPERS,
  ITERATOR_ID,
  ITERATOR_PROTOTYPE_ACCESSORS,
  ITERATOR_PROTOTYPE_ACCESSOR_IDS,
  ITERATOR_STATICS,
  iteratorAccessorId,
} from "../../shared/contracts/iterator-members.js";
import { DATE_NOW_ID, DATE_NOW_METHOD } from "../../shared/contracts/date-now.js";
import { DATE_UTC_DEFAULTS, DATE_UTC_ID, DATE_UTC_METHOD } from "../../shared/contracts/date-utc.js";
import { DATE_COMPONENT_SETTERS, DATE_METHODS, DATE_TIME_METHODS } from "../../shared/contracts/date-components.js";
import {
  KEYED_COLLECTIONS,
  collectionSizeGetterId,
  type KeyedCollection,
} from "../../shared/contracts/keyed-collections.js";
import {
  DISPOSABLE_STACKS,
  type DisposableStackFamily,
  type DisposableStackName,
} from "../../shared/contracts/disposable-stacks.js";
import { WEAK_HOLDERS, type WeakHolderName } from "../../shared/contracts/weak-holders.js";
import { CONSOLE_METHODS } from "../../shared/contracts/console-output.js";
import { ARRAY_UNSCOPABLES } from "../../shared/contracts/array-unscopables.js";
import { MATH_EXTREMA_NAMES } from "../../shared/contracts/math-extrema.js";
import { MATH_METHOD_LENGTHS, MATH_METHODS_CALLED_AS_VALUES } from "../../shared/contracts/math-methods.js";
import {
  NATIVE_PROMISE_METHODS,
  NATIVE_PROMISE_STATICS,
  ASYNC_GENERATOR_FUNCTIONS,
  AWAIT_FUNCTIONS,
  KEYED_COMBINATORS,
  KEYED_ELEMENT_FUNCTIONS,
  PROMISE_ABSTRACT_FUNCTIONS,
  PROMISE_FAMILY,
} from "../../shared/contracts/promise-members.js";
import { ATOMICS_OBJECT as ATOMICS } from "../../shared/contracts/atomics-methods.js";
import { REFLECT_OBJECT as REFLECT } from "../../shared/contracts/reflect-methods.js";
import {
  ANNEX_B_STRING_FUNCTION_NAMES,
  HELD_STRING_FUNCTION_NAMES,
  URI_FUNCTION_NAMES,
} from "../../shared/contracts/realm-string-functions.js";
import type { RealmMethod as Method } from "../../shared/contracts/realm-method.js";
import {
  INTL_NAMESPACE,
  INTL_SERVICES,
  INTL_SERVICE_LENGTH,
  INTL_SERVICE_REQUIRES,
  INTL_SERVICE_STATICS,
  INTL_ID,
  INTL_KEYS,
  intlBoundGetterId,
  intlServicePath,
  type IntlServiceName,
} from "../../shared/contracts/intl-services.js";
import { PROXY_ID, PROXY_LENGTH, PROXY_STATICS, REVOKER_ID } from "../../shared/contracts/proxy.js";
import {
  SPECIES_CONSTRUCTORS,
  speciesGetterId,
  type SpeciesConstructor,
} from "../../shared/contracts/realm-species.js";
import { RE_FLAGS } from "./regexp-bytecode.js";
import {
  accessor,
  accessorFunction,
  callable,
  data,
  functionPrototype,
  legacyProperty,
  methodProperties,
  objectPrototype,
  realmMethodId,
  reference,
  symbolKeyed,
  throwTypeError,
  toStringTag,
  type NativeRealmIntrinsic,
  type NativeRealmProperty,
} from "./realm-catalog-rows.js";
import { PROTO_GETTER_ID, PROTO_KEY, PROTO_SETTER_ID } from "./program-accessors.js";
import {
  COMPLETE_ROW_IDS,
  SYMBOL_TO_PRIMITIVE_ID,
  UNLISTED_MEMBER_ROWS,
  unlistedProperties,
} from "./realm-unlisted-members.js";
import { WELL_KNOWN_SYMBOL_IDS, type WellKnownSymbolName } from "./well-known-symbols.js";
import { REGEXP_SYMBOL_METHODS } from "./regexp-symbol-methods.js";
import {
  COLLECTION_DEFAULT_ITERATION,
  COLLECTION_ITERATOR_KINDS,
  ITERATION_KINDS,
  ITERATOR_OBJECTS,
  ITERATOR_OBJECT_METHODS,
  LAZY_ITERATOR_METHODS,
  LAZY_ITERATOR_OBJECTS,
  lazyIteratorPrototypeId,
  type IteratorObjectFamily,
  type LazyIteratorKind,
  type LazyIteratorMethod,
  iteratorPrototypeId,
  type IteratorObjectKind,
} from "./iterator-objects.js";
import {
  accessesBigIntElement,
  BUFFER_ACCESSORS,
  BUFFER_CONSTRUCTORS,
  BUFFER_GETTER_IDS,
  BUFFER_RESIZE_METHODS,
  BUFFER_TRANSFER_IDS,
  BUFFER_TRANSFER_METHODS,
  NAMED_BUFFER_ACCESSORS,
  NAMED_BUFFER_GETTER_IDS,
  DATA_VIEW_METHODS,
  DATA_VIEW_METHOD_ROWS,
  ARRAY_BUFFER_STATICS,
  BIGINT_ELEMENTS,
  BIGINT_ARRAY_IDS,
  ELEMENT_SIZE,
  TYPED_ARRAY_ELEMENTS,
  TYPED_ARRAY_ID,
  TYPED_ARRAY_METHOD_LENGTHS,
  TYPED_ARRAY_METHODS,
  TYPED_ARRAY_PROTOTYPE_ID,
  TYPED_ARRAY_ROW_IDS,
  TYPED_ARRAY_STATIC_LENGTHS,
  TYPED_ARRAY_STATICS,
  UINT8_ARRAY_METHOD_LENGTHS,
  UINT8_ARRAY_METHODS,
  UINT8_ARRAY_STATIC_LENGTHS,
  UINT8_ARRAY_STATICS,
  bufferGetterId,
  ARRAY_BUFFER_IS_VIEW,
  type BufferAccessorOwner,
  type DataViewMethod,
  type NamedBufferAccessor,
} from "./realm-buffer-family.js";
import {
  ERROR_CAPTURE_STACK_TRACE_ID,
  ERROR_IS_ERROR,
  ERROR_STACK_GETTER_ID,
  ERROR_STACK_SETTER_ID,
  ES5_ERROR_CONSTRUCTORS,
  NATIVE_ERROR_CONSTRUCTORS,
  errorParameters,
  type NativeErrorConstructor,
} from "./realm-error-family.js";
import { ERROR_STACK_ROWS } from "./realm-error-stack.js";

/** (#8547) The row types and builders live beside the catalog, which re-exports what its readers use. */
export type {
  NativeRealmIntrinsic,
  NativeRealmProperty,
  NativeRealmPropertyKey,
  NativeRealmPropertyValue,
} from "./realm-catalog-rows.js";
export { realmMethodId } from "./realm-catalog-rows.js";
/**
 * (#7932, #7978) The buffer family's and (#8353) the Error family's names and contracts live beside the catalog, which
 * re-exports them.
 */
export * from "./realm-buffer-family.js";
export * from "./realm-error-family.js";

const objectStatics: readonly Method[] = [
  ["assign", 2, ["ToObject", "OwnPropertyKeys", "GetOwnProperty", "Get", "Set"]],
  ["create", 2, ["OrdinaryObjectCreate", "ObjectDefineProperties"]],
  ["defineProperties", 2, ["ObjectDefineProperties"]],
  ["defineProperty", 3, ["ToPropertyKey", "ToPropertyDescriptor", "DefinePropertyOrThrow"]],
  ["entries", 1, ["ToObject", "EnumerableOwnProperties", "CreateArrayFromList"]],
  ["freeze", 1, ["SetIntegrityLevel"]],
  ["fromEntries", 1, ["RequireObjectCoercible", "OrdinaryObjectCreate", "AddEntriesFromIterable", "ToPropertyKey"]],
  ["getOwnPropertyDescriptor", 2, ["ToObject", "ToPropertyKey", "GetOwnProperty", "FromPropertyDescriptor"]],
  ["getOwnPropertyDescriptors", 1, ["ToObject", "OwnPropertyKeys", "GetOwnProperty", "FromPropertyDescriptor"]],
  ["getOwnPropertyNames", 1, ["GetOwnPropertyKeys"]],
  ["getOwnPropertySymbols", 1, ["GetOwnPropertyKeys"]],
  ["getPrototypeOf", 1, ["ToObject", "GetPrototypeOf"]],
  ["groupBy", 2, ["GroupBy", "OrdinaryObjectCreate", "CreateArrayFromList"]],
  ["hasOwn", 2, ["ToObject", "ToPropertyKey", "HasOwnProperty"]],
  ["is", 2, ["SameValue"]],
  ["isExtensible", 1, ["IsExtensible"]],
  ["isFrozen", 1, ["TestIntegrityLevel"]],
  ["isSealed", 1, ["TestIntegrityLevel"]],
  ["keys", 1, ["ToObject", "EnumerableOwnProperties", "CreateArrayFromList"]],
  ["preventExtensions", 1, ["PreventExtensions"]],
  ["seal", 1, ["SetIntegrityLevel"]],
  ["setPrototypeOf", 2, ["RequireObjectCoercible", "SetPrototypeOf"]],
  ["values", 1, ["ToObject", "EnumerableOwnProperties", "CreateArrayFromList"]],
];
/**
 * (#8582) The native `Object` statics that keep the selector their catalog row had before they were native: one among
 * the first selectors would move every later one.
 */
const APPENDED_OBJECT_STATICS = ["fromEntries", "groupBy", "assign", "setPrototypeOf", "entries", "values"] as const;
/**
 * (#7354 O1) The `Object` statics whose call form the Prepared path lowers: the realm's descriptor bodies serve them
 * (`object-static-bodies.ts`). With {@link NATIVE_OBJECT_PROTOTYPE_METHODS}, the lists of what is native; every other
 * row is `unavailable`.
 */
const NATIVE_OBJECT_STATICS = Object.freeze([
  "create",
  "defineProperties",
  "defineProperty",
  "freeze",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "getOwnPropertyNames",
  "getOwnPropertySymbols",
  "getPrototypeOf",
  "hasOwn",
  "is",
  "isExtensible",
  "isFrozen",
  "isSealed",
  "keys",
  "preventExtensions",
  "seal",
  ...APPENDED_OBJECT_STATICS,
] as const);
export type NativeObjectStatic = (typeof NATIVE_OBJECT_STATICS)[number];
export const OBJECT_STATIC_NAMES = Object.freeze(objectStatics.map(([name]) => name));
/** (#7580) The native `Object` statics whose algorithms a call through a value can execute. */
export const HELD_OBJECT_STATICS: readonly string[] = NATIVE_OBJECT_STATICS;
const OBJECT_QUERY_METHODS = ["hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable"] as const;
/** (#8725) §B.2.2.2-5, which define an accessor property and find one on the [[Prototype]] chain. */
export const OBJECT_ACCESSOR_METHODS = Object.freeze([
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
] as const);
export type ObjectAccessorMethod = (typeof OBJECT_ACCESSOR_METHODS)[number];
/**
 * (#7354 P1) The Object.prototype methods the realm populates: each is a built-in function object on the realm's
 * Object.prototype, and the Prepared path writes its algorithm where a call reads it (`dynamic-prototype-methods.ts`).
 */
export const NATIVE_OBJECT_PROTOTYPE_METHODS = Object.freeze([
  ...OBJECT_QUERY_METHODS,
  ...OBJECT_ACCESSOR_METHODS,
] as const);
export type NativeObjectPrototypeMethod = (typeof NATIVE_OBJECT_PROTOTYPE_METHODS)[number];
export const NUMBER_DECIMAL_FORMAT_METHODS = ["toFixed", "toPrecision", "toExponential"] as const;
export type NativeNumberDecimalFormatMethod = (typeof NUMBER_DECIMAL_FORMAT_METHODS)[number];
/** (#8588) The `mode` operand of `js.object.number-format-exact`: which digits the method's argument counts. */
export const NUMBER_FORMAT_MODE: Readonly<Record<NativeNumberDecimalFormatMethod, number>> = {
  toFixed: 0,
  toPrecision: 1,
  toExponential: 2,
};
export function isNativeNumberDecimalFormatMethod(name: string | undefined): name is NativeNumberDecimalFormatMethod {
  return NUMBER_DECIMAL_FORMAT_METHODS.some((method) => method === name);
}
/**
 * (#7354 P1, #7557) The prototype methods a realm holds by name, by the prototype that holds them: where a key of the
 * program names one, the realm holds the prototype's together, or that one alone ({@link SINGLY_HELD_PROTOTYPE_METHODS};
 * `native-realm-requirements.ts`). Object.prototype's P1
 * methods and Function.prototype's `call`, (#7560) `apply` and `bind`.
 */
export const NATIVE_PROTOTYPE_METHODS = Object.freeze({
  "Object.prototype": NATIVE_OBJECT_PROTOTYPE_METHODS,
  "Function.prototype": Object.freeze(["call", "apply", "bind", "toString"] as const),
});
/**
 * (#7560) The methods of {@link NATIVE_PROTOTYPE_METHODS} a realm holds one by one, each where a key names it: a
 * program that only calls holds `call` alone, (#8725) and one that asks `hasOwnProperty` holds no accessor method.
 */
export const SINGLY_HELD_PROTOTYPE_METHODS: ReadonlySet<string> = new Set([
  ...NATIVE_PROTOTYPE_METHODS["Function.prototype"],
  ...OBJECT_ACCESSOR_METHODS,
]);
/**
 * (#7574) The Object.prototype methods a realm holds with `Object` (§20.1.3.5-7), each as its own row; the Prepared
 * path answers a call of one by identity (`dynamic-builtin-methods.ts`).
 */
export const NATIVE_OBJECT_PROTOTYPE_CONVERSIONS = Object.freeze(["toLocaleString", "toString", "valueOf"] as const);
export type NativeObjectPrototypeConversion = (typeof NATIVE_OBJECT_PROTOTYPE_CONVERSIONS)[number];
/** (#7574) The catalog id of the root every ordinary object's chain ends at. */
export const OBJECT_PROTOTYPE_ID = objectPrototype;
/** (#7557) The catalog id of every function's [[Prototype]]. */
export const FUNCTION_PROTOTYPE_ID = functionPrototype;
/** (#8589) §20.2.3.6: Function.prototype[@@hasInstance], which answers OrdinaryHasInstance(this, V). */
export const HAS_INSTANCE_ID = "%Function.prototype[@@hasInstance]%";
/** (#8547) §23.1.3.41: the object Array.prototype[@@unscopables] holds. */
const ARRAY_UNSCOPABLES_ID = "%Array.prototype[@@unscopables]%";
/** (#7350 B3a) The primitive wrapper constructors (§22.1.1, §21.1.1, §20.3.1). */
export const NATIVE_WRAPPER_CONSTRUCTORS = Object.freeze(["String", "Number", "Boolean"] as const);
export type NativeWrapperConstructor = (typeof NATIVE_WRAPPER_CONSTRUCTORS)[number];
/**
 * (#7561) What `js.object.wrapper-data(object, method, selector)` answers: an object's [[StringData]] /
 * [[NumberData]] / [[BooleanData]] (`undefined` for any other object), or thisXValue of `object` where `method` is a
 * held wrapper prototype's `valueOf` / `toString` (`null` for any other method).
 */
export const WRAPPER_DATA = { slot: 0, valueOf: 1, toString: 2 } as const;
/**
 * (#7692) The access `js.object.unheld(object, key, selector)` asks for: whether a member the realm left out answers
 * it in the realm's stead, before any property `object`'s chain holds. A read meets one anywhere on the chain; a
 * write one of `object`'s own, or past it one that stops OrdinarySet creating `object`'s own property (§10.1.9.2); a
 * delete only one of `object`'s own (§10.1.10.1); (#8523) `own`, an own-property query, the same but V8's `stack`.
 */
export const UNHELD_ACCESS = { read: 0, write: 1, delete: 2, own: 3 } as const;
/** (#7692) The string keys a realm left out of the built-ins it holds, as catalog data or as instructions pushing each. */
export interface UnheldKeys<Key = string, HeldObject = string> {
  /** V8's own `stack` of an error, where the realm lacks it. */
  readonly error: readonly Key[];
  /** (#8827) V8's own keys of the Error constructor, which a read may inherit from a bound target's [[Prototype]]. */
  readonly boundFunction: readonly Key[];
  /** By held object, the keys of its row the kernel does not seed: the `blocking` that stop an inherited write first. */
  readonly objects: readonly {
    readonly object: HeldObject;
    readonly keys: readonly Key[];
    readonly blocking: number;
  }[];
}
export { REALM_BRAND } from "../../shared/contracts/realm-brands.js";
export const NUMBER_PREDICATES = ["isFinite", "isInteger", "isNaN", "isSafeInteger"] as const;
/** (#9162) §19.2.2, §19.2.3: the global functions that ask one of {@link NUMBER_PREDICATES} of their argument's ToNumber. */
export const GLOBAL_NUMBER_PREDICATES = [
  "isNaN",
  "isFinite",
] as const satisfies readonly (typeof NUMBER_PREDICATES)[number][];
/** (#8328, #8215) §22.1.2: String's statics the realm calls natively over their argument vector (`dynamic-string-statics.ts`). */
export const NATIVE_STRING_STATICS = ["fromCharCode", "fromCodePoint", "raw"] as const;
/** (#7352, #8083, #8415) §23.1.2: Array's statics, each native (IsArray is the realm's brand test); their rows: `arrayStatics`. */
export const ARRAY_STATICS = ["isArray", "from", "of", "fromAsync"] as const;
/** The catalog id of `next` of the iterator objects of `kind`. */
export const iteratorNextId = (kind: IteratorObjectKind): string =>
  realmMethodId(ITERATOR_OBJECTS[kind].prototype, ...ITERATOR_OBJECT_METHODS);
export const ARRAY_ITERATOR_PROTOTYPE_ID = iteratorPrototypeId("Array");
/** (#8361) The catalog id of the method `name` of the iterators made over another. */
export const lazyIteratorMethodId = (kind: LazyIteratorKind, name: LazyIteratorMethod): string =>
  realmMethodId(LAZY_ITERATOR_OBJECTS[kind].prototype, name);
export const NATIVE_ARRAY_PROTOTYPE_ALGORITHMS = [
  "pop",
  "push",
  "indexOf",
  "includes",
  "lastIndexOf",
  "join",
  "toLocaleString",
  "forEach",
  "every",
  "some",
  "find",
  "findIndex",
  "filter",
  "map",
  "reduce",
  "reduceRight",
  "concat",
  "slice",
  "reverse",
  "sort",
  "shift",
  "unshift",
  "at",
  "splice",
  "flat",
  "flatMap",
  "findLast",
  "findLastIndex",
  "toReversed",
  "toSorted",
  "toSpliced",
  "with",
  "fill",
  "copyWithin",
  ...ITERATION_KINDS,
] as const;
export const REGEXP_ID = "%RegExp%";
export const REGEXP_PROTOTYPE_ID = "%RegExp.prototype%";
export const REGEXP_TEST_METHOD = "test";
/** (#8847) §22.2.5.1, the one method of %RegExp% itself. */
export const REGEXP_ESCAPE_METHOD = "escape";
export const REGEXP_EXEC_METHOD = "exec";
/** (#8423) Annex B.2.4.1. */
export const REGEXP_COMPILE_METHOD = "compile";
/** (#7920) String.prototype.match: for a non-global RegExp its answer is `exec`'s match Array. */
export const STRING_MATCH_METHOD = "match";
/**
 * (#7739) %RegExp.prototype%'s getter-only accessors (§22.2.6): `flags`, the flag getters (`RE_FLAGS`, in `flags`'
 * order) and `source`, whose answer for %RegExp.prototype% itself is `"(?:)"`.
 */
export const REGEXP_ACCESSORS = ["flags", ...RE_FLAGS.map(([getter]) => getter), "source"] as const;
export type RegExpAccessor = (typeof REGEXP_ACCESSORS)[number];
export const regexpGetterId = (name: RegExpAccessor) => `%get RegExp.prototype.${name}%`;
export const REGEXP_GETTER_IDS: readonly string[] = REGEXP_ACCESSORS.map(regexpGetterId);
/**
 * (#8150) %RegExp%'s legacy static accessors (legacy RegExp features proposal, which V8 ships): the parts of the last
 * match, each getter-only but `input` and `$_`. The realm does not model them: each function is unavailable, so a
 * read of one aborts instead of missing.
 */
const REGEXP_LEGACY_STATICS = [
  ...["input", "$_"].map((name) => [name, true] as const),
  ...["lastMatch", "$&", "lastParen", "$+", "leftContext", "$`", "rightContext", "$'"].map(
    (name) => [name, false] as const,
  ),
  ...Array.from({ length: 9 }, (_, index) => [`$${index + 1}`, false] as const),
];
const regexpLegacyId = (kind: "get" | "set", name: string) => `%${kind} RegExp.${name}%`;
export const REGEXP_LEGACY_STATIC_IDS: readonly string[] = REGEXP_LEGACY_STATICS.flatMap(([name, settable]) => [
  regexpLegacyId("get", name),
  ...(settable ? [regexpLegacyId("set", name)] : []),
]);
export const REGEXP_PROTOTYPE_SOURCE = "(?:)";
/**
 * (#7715) The realm contracts that run RegExpBuiltinExec: `test`'s match, `exec`'s Array, (#7700)
 * String.prototype.replace's string and split's Array. Kept here, below both the IR and the backend, so neither
 * imports the other for it.
 */
export const REGEXP_MATCH_CONTRACTS = Object.freeze([
  "js.object.regexp-match",
  "js.object.regexp-exec",
  "js.object.regexp-replace",
  "js.object.regexp-split",
] as const);
export const DATE_ID = "%Date%";
export const DATE_PROTOTYPE_ID = "%Date.prototype%";
/** (#8154) `Date.parse`: held as a value, so its descriptor and identity are the realm's; its call is not modelled. */
const DATE_PARSE_METHOD = "parse";
const html = (tag: string, attribute?: string) => ({ tag, attribute });
/**
 * (#3069, #8588) §B.2.2.2–§B.2.2.14: the Annex B String.prototype HTML methods, each CreateHTML of its tag and, for a
 * method of one argument, of the attribute that argument's value fills.
 */
export const STRING_HTML_METHODS = {
  anchor: html("a", "name"),
  big: html("big"),
  blink: html("blink"),
  bold: html("b"),
  fixed: html("tt"),
  fontcolor: html("font", "color"),
  fontsize: html("font", "size"),
  italics: html("i"),
  link: html("a", "href"),
  small: html("small"),
  strike: html("strike"),
  sub: html("sub"),
  sup: html("sup"),
} as const;
export type StringHtmlMethod = keyof typeof STRING_HTML_METHODS;
export const STRING_HTML_METHOD_NAMES = Object.keys(STRING_HTML_METHODS) as StringHtmlMethod[];
export const isStringHtmlMethod = (name: string): name is StringHtmlMethod => Object.hasOwn(STRING_HTML_METHODS, name);
export const NATIVE_STRING_PROTOTYPE_ALGORITHMS = [
  "toLowerCase",
  "toUpperCase",
  "toLocaleLowerCase",
  "toLocaleUpperCase",
  "trim",
  "trimStart",
  "trimEnd",
  "indexOf",
  "lastIndexOf",
  STRING_MATCH_METHOD,
  "search",
  "replace",
  "charCodeAt",
  "codePointAt",
  "charAt",
  "slice",
  "split",
  "substr",
  "substring",
  "concat",
  "includes",
  "startsWith",
  "endsWith",
  "at",
  "normalize",
  "repeat",
  "isWellFormed",
  "toWellFormed",
  "matchAll",
  "replaceAll",
  "padStart",
  "padEnd",
  "normalize",
  "localeCompare",
  ...STRING_HTML_METHOD_NAMES,
] as const;
export type NativeStringPrototypeAlgorithm = (typeof NATIVE_STRING_PROTOTYPE_ALGORITHMS)[number];
/** (#7732) §21.2: the BigInt constructor and its prototype's methods answered natively (thisBigIntValue). */
export const BIGINT_ID = "%BigInt%";
export const BIGINT_PROTOTYPE_ID = "%BigInt.prototype%";
export const BIGINT_PROTOTYPE_METHODS = ["toString", "valueOf"] as const;
export const BIGINT_STATICS = ["asIntN", "asUintN"] as const;
/** (#7934) §20.4: the Symbol constructor and its prototype's methods answered natively (thisSymbolValue). */
export const SYMBOL_ID = "%Symbol%";
export const SYMBOL_PROTOTYPE_ID = "%Symbol.prototype%";
export const SYMBOL_PROTOTYPE_METHODS = ["toString", "valueOf"] as const;
export const SYMBOL_STATICS = ["for", "keyFor"] as const;
/** (#7934) §20.4.3.2: the getter of `Symbol.prototype.description`, native (`native-realm-symbols.ts`). */
export const SYMBOL_DESCRIPTION_GETTER_ID = "%get Symbol.prototype.description%";
/**
 * (#8038) §27.1.2, §27.5.1: the generator family's objects, and %GeneratorPrototype%'s methods, each a resume of the
 * receiver's frame in its own mode (`RESUME_MODE`).
 */
export const GENERATOR_PROTOTYPE_ID = "%GeneratorPrototype%";
export const ITERATOR_PROTOTYPE_ID = "%IteratorPrototype%";
/** (#8119) §27.1.2.1: %IteratorPrototype%[@@iterator], which answers its `this`. */
export const ITERATOR_PROTOTYPE_ITERATOR_ID = "%IteratorPrototype[@@iterator]%";
/** (#8129) §22.1.3.36: String.prototype[@@iterator], which creates a String iterator over ToString of its `this`. */
export const STRING_ITERATOR_ID = "%String.prototype[@@iterator]%";
/** The family's objects, each of which a program that owns a generator holds. */
export const GENERATOR_OBJECT_IDS = [ITERATOR_PROTOTYPE_ID, GENERATOR_PROTOTYPE_ID];
/**
 * (#8121) §27.3.3: %GeneratorFunction.prototype%, `constructor` of %GeneratorPrototype% and (#8130) every generator
 * function's [[Prototype]], held with the generator family; its own [[Prototype]] is Function.prototype, a realm entry.
 */
export const GENERATOR_FUNCTION_PROTOTYPE_ID = "%GeneratorFunction.prototype%";
/**
 * (#8138) §27.3.1: %GeneratorFunction%, `constructor` of %GeneratorFunction.prototype%, whose [[Prototype]] is
 * %Function%; its call (dynamic code) is the run-time abort.
 */
export const GENERATOR_FUNCTION_ID = "%GeneratorFunction%";
export const GENERATOR_METHODS = ["next", "return", "throw"] as const;
/** (#8386) §27.1.3, §27.6.1, §27.4: the async generator family's objects, as the generator family's. */
export const ASYNC_ITERATOR_PROTOTYPE_ID = "%AsyncIteratorPrototype%";
export const ASYNC_ITERATOR_PROTOTYPE_ITERATOR_ID = "%AsyncIteratorPrototype[@@asyncIterator]%";
export const ASYNC_GENERATOR_PROTOTYPE_ID = "%AsyncGeneratorPrototype%";
export const ASYNC_GENERATOR_FUNCTION_PROTOTYPE_ID = "%AsyncGeneratorFunction.prototype%";
export const ASYNC_GENERATOR_FUNCTION_ID = "%AsyncGeneratorFunction%";
/** (#8368) §27.10.1, §27.10.3: %AsyncFunction% and the [[Prototype]] of every async function. */
export const ASYNC_FUNCTION_PROTOTYPE_ID = "%AsyncFunction.prototype%";
export const ASYNC_FUNCTION_ID = "%AsyncFunction%";
export type GeneratorMethod = (typeof GENERATOR_METHODS)[number];
/** (#7561) thisXValue and its ToString, native on every wrapper prototype (`dynamic-builtin-methods.ts`). */
const WRAPPER_THIS_VALUE_METHODS = ["toString", "valueOf"] as const;
/**
 * The one answer to "is `parent.name` native": the lists above. (#7903) Every key is written out and none is spread
 * in, so a prototype listed twice is a compile error (TS1117) instead of a later list silently replacing an earlier.
 */
const NATIVE_MEMBERS: Readonly<Record<string, readonly string[]>> = {
  Number: NUMBER_PREDICATES,
  Object: NATIVE_OBJECT_STATICS,
  String: NATIVE_STRING_STATICS,
  "Function.prototype": NATIVE_PROTOTYPE_METHODS["Function.prototype"],
  "Object.prototype": [...NATIVE_OBJECT_PROTOTYPE_METHODS, ...NATIVE_OBJECT_PROTOTYPE_CONVERSIONS],
  "Error.prototype": ["toString"],
  "String.prototype": [...WRAPPER_THIS_VALUE_METHODS, ...NATIVE_STRING_PROTOTYPE_ALGORITHMS],
  "Number.prototype": [...WRAPPER_THIS_VALUE_METHODS, ...NUMBER_DECIMAL_FORMAT_METHODS],
  "Boolean.prototype": WRAPPER_THIS_VALUE_METHODS,
  Array: ARRAY_STATICS,
  "Array.prototype": NATIVE_ARRAY_PROTOTYPE_ALGORITHMS,
  Error: [ERROR_IS_ERROR],
  Date: [DATE_UTC_METHOD],
  "Date.prototype": DATE_METHODS,
  BigInt: BIGINT_STATICS,
  "BigInt.prototype": BIGINT_PROTOTYPE_METHODS,
  Symbol: SYMBOL_STATICS,
  "Symbol.prototype": SYMBOL_PROTOTYPE_METHODS,
  RegExp: [REGEXP_ESCAPE_METHOD],
  "RegExp.prototype": [REGEXP_EXEC_METHOD, REGEXP_TEST_METHOD, REGEXP_COMPILE_METHOD],
  ...Object.fromEntries(KEYED_COLLECTIONS.map(({ name, native }) => [`${name}.prototype`, native])),
  ...Object.fromEntries(
    WEAK_HOLDERS.map(({ name, methods }) => [`${name}.prototype`, methods.map(([method]) => method)]),
  ),
  "ArrayBuffer.prototype": ["slice", ...BUFFER_TRANSFER_METHODS, BUFFER_RESIZE_METHODS.ArrayBuffer],
  "SharedArrayBuffer.prototype": ["slice", BUFFER_RESIZE_METHODS.SharedArrayBuffer],
  "DataView.prototype": DATA_VIEW_METHODS,
  ArrayBuffer: [ARRAY_BUFFER_IS_VIEW],
  TypedArray: TYPED_ARRAY_STATICS,
  "TypedArray.prototype": TYPED_ARRAY_METHODS,
  Uint8Array: UINT8_ARRAY_STATICS,
  "Uint8Array.prototype": UINT8_ARRAY_METHODS,
  GeneratorPrototype: GENERATOR_METHODS,
  Iterator: ITERATOR_STATICS.map(([name]) => name),
  ...Object.fromEntries(Object.values(LAZY_ITERATOR_OBJECTS).map((row) => [row.prototype, LAZY_ITERATOR_METHODS])),
  AsyncGeneratorPrototype: GENERATOR_METHODS,
  IteratorPrototype: ITERATOR_HELPERS.map(([name]) => name),
  ...Object.fromEntries(Object.values(ITERATOR_OBJECTS).map((row) => [row.prototype, ITERATOR_OBJECT_METHODS])),
  Promise: NATIVE_PROMISE_STATICS,
  "Promise.prototype": NATIVE_PROMISE_METHODS,
  ...Object.fromEntries(Object.values(DISPOSABLE_STACKS).map(({ prototype, methods }) => [prototype, methods])),
  Proxy: PROXY_STATICS.map(([name]) => name),
};
const isNativeMember = (parent: string, name: string): boolean => NATIVE_MEMBERS[parent]?.includes(name) === true;
const objectMethods: readonly Method[] = [
  ["hasOwnProperty", 1, ["ToPropertyKey", "ToObject", "HasOwnProperty"]],
  ["isPrototypeOf", 1, ["ToObject", "GetPrototypeOf", "SameValue"]],
  ["propertyIsEnumerable", 1, ["ToPropertyKey", "ToObject", "GetOwnProperty"]],
  ["toLocaleString", 0, ["Invoke"]],
  ["toString", 0, ["ToObject", "IsArray", "Get:Symbol.toStringTag"]],
  ["valueOf", 0, ["ToObject"]],
];
const legacyMethods: readonly Method[] = [
  ["__defineGetter__", 2, ["ToObject", "IsCallable", "ToPropertyKey", "DefinePropertyOrThrow"]],
  ["__defineSetter__", 2, ["ToObject", "IsCallable", "ToPropertyKey", "DefinePropertyOrThrow"]],
  ["__lookupGetter__", 1, ["ToObject", "ToPropertyKey", "GetOwnProperty", "GetPrototypeOf"]],
  ["__lookupSetter__", 1, ["ToObject", "ToPropertyKey", "GetOwnProperty", "GetPrototypeOf"]],
];
const functionMethods: readonly Method[] = [
  ["apply", 2, ["IsCallable", "CreateListFromArrayLike", "Call"]],
  [
    "bind",
    1,
    ["IsCallable", "BoundFunctionCreate", "Get", "ToIntegerOrInfinity", "SetFunctionLength", "SetFunctionName"],
  ],
  ["call", 1, ["IsCallable", "Call"]],
  ["toString", 0, ["HostHasSourceTextAvailable", "SourceText", "InitialName", "IsCallable"]],
];
/** The catalog id of the member `name` of the intrinsic `parent` (`%Object.prototype.hasOwnProperty%`). */
export const ARRAY_ITERATOR_NEXT_ID = iteratorNextId("Array");
/** (#8361) The prototype of the iterators made over another, of the kind `kind`, with its methods. */
export const lazyIteratorIds = (kind: LazyIteratorKind): readonly string[] => [
  lazyIteratorPrototypeId(kind),
  ...LAZY_ITERATOR_METHODS.map((name) => lazyIteratorMethodId(kind, name)),
];
const ITERATOR_STATIC_IDS = ITERATOR_STATICS.map(([name]) => realmMethodId("Iterator", name));
const ITERATOR_HELPER_IDS = ITERATOR_HELPERS.map(([name]) => realmMethodId("IteratorPrototype", name));
/** (#8371) The methods of %Iterator% and of %IteratorPrototype%. */
export const ITERATOR_METHOD_IDS: readonly string[] = [...ITERATOR_STATIC_IDS, ...ITERATOR_HELPER_IDS];
export const GENERATOR_METHOD_IDS = GENERATOR_METHODS.map((name) => realmMethodId("GeneratorPrototype", name));
export const ASYNC_GENERATOR_METHOD_IDS = GENERATOR_METHODS.map((name) =>
  realmMethodId("AsyncGeneratorPrototype", name),
);
export const REGEXP_TEST_ID = realmMethodId("RegExp.prototype", REGEXP_TEST_METHOD);
export const REGEXP_COMPILE_ID = realmMethodId("RegExp.prototype", REGEXP_COMPILE_METHOD);
export const REGEXP_EXEC_ID = realmMethodId("RegExp.prototype", REGEXP_EXEC_METHOD);
export const REGEXP_ESCAPE_ID = realmMethodId("RegExp", REGEXP_ESCAPE_METHOD);
const regexpStatics: readonly Method[] = [[REGEXP_ESCAPE_METHOD, 1, ["EncodeForRegExpEscape"]]];
const regexpMethods: readonly Method[] = [
  [REGEXP_EXEC_METHOD, 1, ["ToString", "RegExpBuiltinExec"]],
  [REGEXP_TEST_METHOD, 1, ["ToString", "RegExpExec"]],
  ["toString", 0, ["ToString"]],
];
/** (#8423) Annex B.2.4; its key stays last, so no literal of a program without it moves. */
const regexpCompileMethod: Method = [REGEXP_COMPILE_METHOD, 2, ["RegExpInitialize"]];

/** The catalog id of the intrinsic the global `name` names (`%Math%`). */
export const intrinsicId = (name: string) => `%${name}%`;
function members(parent: string, rows: readonly Method[], legacy = false): NativeRealmIntrinsic[] {
  return rows.map(([name, length, requires]) =>
    callable(
      realmMethodId(parent, name),
      name,
      length,
      parent + "." + name,
      requires,
      [],
      false,
      isNativeMember(parent, name) ? "native" : "unavailable",
      legacy,
    ),
  );
}
const errorToString: Method = ["toString", 0, ["Get", "ToString"]];
/** (#8353) §20.5.2.1: Error.isError reads only its argument's [[ErrorData]] slot. */
const isError: readonly Method[] = [[ERROR_IS_ERROR, 1, []]];
/**
 * A plain object the realm serves under the global `name`: its `methods` as own properties, each row held on its
 * own. `identityOnly`: the members modelled, where the object has more.
 */
interface PlainObject {
  readonly name: string;
  readonly methods: readonly Method[];
  readonly identityOnly?: readonly string[];
  readonly constants?: readonly NativeRealmProperty[];
  readonly initialStringKeys?: readonly string[];
  /** Its methods are enumerable (the console's are; Math's, like every ECMAScript built-in's, are not). */
  readonly enumerable?: true;
  /** It holds its own `@@toStringTag` with its initial name. */
  readonly tagged?: true;
  /** Methods with a native algorithm for a call through the function value. Omit when all are native. */
  readonly nativeMethods?: readonly string[];
}
export const MATH_ID = intrinsicId("Math");
const MATH_CONSTANTS = ["E", "LN10", "LN2", "LOG10E", "LOG2E", "PI", "SQRT1_2", "SQRT2"] as const;
const mathInitialKeys = Object.freeze([...Object.keys(MATH_METHOD_LENGTHS), ...MATH_CONSTANTS]);
export const initialObjectStringKeys = (id: string): readonly string[] | undefined =>
  MODELLED_ROWS.get(id)?.initialStringKeys;
/** (#8138) Whether the catalog row `id` lists every own key of its object (`NativeRealmIntrinsic.listsEveryOwnKey`). */
export const listsEveryOwnKey = (id: string): boolean => MODELLED_ROWS.get(id)?.listsEveryOwnKey === true;
const mathRequires: Readonly<Record<string, readonly string[] | undefined>> = {
  pow: ["ToNumber", "Number::exponentiate"],
  random: ["ImplementationDefinedRandom"],
  sumPrecise: ["GetIterator"],
  imul: ["ToUint32"],
  clz32: ["ToUint32"],
};
const MATH: PlainObject = {
  name: "Math",
  methods: Object.entries(MATH_METHOD_LENGTHS).map(
    ([name, length]): Method => [name, length, mathRequires[name] ?? ["ToNumber"]],
  ),
  nativeMethods: MATH_METHODS_CALLED_AS_VALUES,
  tagged: true,
  constants: MATH_CONSTANTS.map((name) => data(name, { kind: "number", value: Math[name] }, false, false)),
  initialStringKeys: mathInitialKeys,
};
/** (#7709) The standalone realm's console (#6671): its output methods and no other member. No ECMAScript intrinsic. */
const CONSOLE: PlainObject = {
  name: "console",
  methods: CONSOLE_METHODS.map((name): Method => [name, 0, ["Formatter"]]),
  // A host's console has more members (`table`, …): a read of one is the run-time abort, never a wrong `undefined`.
  identityOnly: CONSOLE_METHODS,
  enumerable: true,
  tagged: true,
};
/**
 * (#7771) §25.5: the JSON object with every method as a function value. The realm answers `parse`
 * (`REALM_OBJECT_ALGORITHMS`); a call of another is the run-time abort.
 */
const JSON_OBJECT: PlainObject = {
  name: "JSON",
  methods: [
    ["parse", 2, ["ToString", "ParseJSON", "InternalizeJSONProperty"]],
    ["stringify", 3, ["SerializeJSONProperty"]],
    ["rawJSON", 1, ["ToString", "ParseJSON"]],
    ["isRawJSON", 1, ["[[IsRawJSON]]"]],
  ],
  tagged: true,
  nativeMethods: [],
};
const SPECIES_ROWS = new Map(SPECIES_CONSTRUCTORS.map((name) => [intrinsicId(name), speciesGetterId(name)]));
/**
 * (#8119) §23.1.3.42, §23.2.3.37, §27.1.2.1: the owners of a default iterator, each with the function its own
 * `@@iterator` holds: Array.prototype's and %TypedArray%.prototype's is their `values`; (#8126) §24.1.3.12, §24.2.3.11:
 * Map.prototype's is its `entries`, Set.prototype's its `values`; (#8129) §22.1.3.36: String.prototype's is its own.
 */
export const DEFAULT_ITERATORS: ReadonlyMap<string, string> = new Map([
  ["%Array.prototype%", realmMethodId("Array.prototype", "values")],
  [TYPED_ARRAY_PROTOTYPE_ID, realmMethodId("TypedArray.prototype", "values")],
  [ITERATOR_PROTOTYPE_ID, ITERATOR_PROTOTYPE_ITERATOR_ID],
  ...COLLECTION_ITERATOR_KINDS.map((name): [string, string] => [
    `%${name}.prototype%`,
    realmMethodId(`${name}.prototype`, COLLECTION_DEFAULT_ITERATION[name]),
  ]),
  ["%String.prototype%", STRING_ITERATOR_ID],
]);
/** (#8589) §23.1.3.41: the owner of an `@@unscopables` object, with the object. */
const UNSCOPABLES_OBJECTS: ReadonlyMap<string, string> = new Map([["%Array.prototype%", ARRAY_UNSCOPABLES_ID]]);
export const DATE_TO_PRIMITIVE_ID = "%Date.prototype[@@toPrimitive]%";
/** (#8903) §21.4.4.45: the owner of an `@@toPrimitive`, with its method. */
const TO_PRIMITIVE_METHODS: ReadonlyMap<string, string> = new Map([[DATE_PROTOTYPE_ID, DATE_TO_PRIMITIVE_ID]]);
/** Its row, held with itself. */
const dateToPrimitiveRow = (): NativeRealmIntrinsic => ({
  ...callable(
    DATE_TO_PRIMITIVE_ID,
    "[Symbol.toPrimitive]",
    1,
    "Date.prototype [ @@toPrimitive ]",
    ["OrdinaryToPrimitive"],
    [],
    false,
    "native",
  ),
  heldWith: DATE_TO_PRIMITIVE_ID,
});
/**
 * (#8589) The values under a well-known symbol that the realm holds only where the source reads the key by name, by
 * symbol, each with its owner: that read (`Symbol.hasInstance`) names them, and elsewhere their owners are unheld for
 * the key.
 */
export const SPELLED_SYMBOL_KEYED_VALUES: ReadonlyMap<WellKnownSymbolName, ReadonlyMap<string, string>> = new Map([
  ["hasInstance", new Map([[FUNCTION_PROTOTYPE_ID, HAS_INSTANCE_ID]])],
  ["unscopables", UNSCOPABLES_OBJECTS],
  ["toPrimitive", TO_PRIMITIVE_METHODS],
]);
/**
 * The rows, each with its own symbol-keyed properties last: (#8108) a species constructor's `@@species` accessor
 * (getter-only, configurable), (#8119) a default iterator's owner's `@@iterator` and (#8565) a disposer's owner's
 * `@@dispose` or `@@asyncDispose` (writable, configurable), (#8589) then an `@@unscopables` owner's object and (#8903)
 * an `@@toPrimitive` owner's method (read-only, configurable).
 */
function withSymbolKeys(rows: readonly NativeRealmIntrinsic[]): NativeRealmIntrinsic[] {
  return rows.map((row) => {
    const own = SYMBOL_KEYED_OWNERS.flatMap(([owners, property]) => {
      const value = owners.get(row.id);
      return value === undefined ? [] : [property(value)];
    });
    return own.length === 0 ? row : { ...row, properties: [...row.properties, ...own] };
  });
}
/** The owners of a value under a well-known symbol, each with that value, and the property it takes. */
type SymbolKeyedOwners = readonly [
  owners: ReadonlyMap<string, string>,
  property: (value: string) => NativeRealmProperty,
];
/** (#8565, #8898) A stack's prototype, which holds the function object of its disposer under the disposer's symbol. */
const DISPOSERS = Object.values(DISPOSABLE_STACKS).map(
  ({ prototype, disposer, symbol }): SymbolKeyedOwners => [
    new Map([[intrinsicId(prototype), realmMethodId(prototype, disposer)]]),
    (method) => symbolKeyed(reference("", method), `Symbol.${symbol}`),
  ],
);
const SYMBOL_KEYED_OWNERS: readonly SymbolKeyedOwners[] = [
  [SPECIES_ROWS, (getter) => symbolKeyed(accessor("", getter), "Symbol.species")],
  [DEFAULT_ITERATORS, (iterator) => symbolKeyed(reference("", iterator), "Symbol.iterator")],
  ...DISPOSERS,
  [UNSCOPABLES_OBJECTS, (names) => symbolKeyed(reference("", names, false), "Symbol.unscopables")],
  [TO_PRIMITIVE_METHODS, (method) => symbolKeyed(reference("", method, false), "Symbol.toPrimitive")],
];
/** (#8108) `get [Symbol.species]` of the constructor `name`, which answers its `this`: held with itself. */
const speciesGetterRow = (name: SpeciesConstructor): NativeRealmIntrinsic => ({
  ...accessorFunction("get", speciesGetterId(name), "[Symbol.species]", `${name} [ @@species ]`, [], "native"),
  heldWith: speciesGetterId(name),
});
/** A plain object's catalog ids: its own, then each method's. */
const plainObjectIds = ({ name, methods }: PlainObject): string[] => [
  intrinsicId(name),
  ...methods.map(([method]) => realmMethodId(name, method)),
];
function plainObjectRows(plain: PlainObject): NativeRealmIntrinsic[] {
  const { name, methods, identityOnly, enumerable, tagged, nativeMethods } = plain;
  const [id, ...methodIds] = plainObjectIds(plain) as [string, ...string[]];
  const object: NativeRealmIntrinsic = {
    id,
    heldWith: id,
    aliases: [id, name],
    prototype: objectPrototype,
    extensible: true,
    immutablePrototype: false,
    constructible: false,
    normativeOptional: false,
    legacy: false,
    ...(identityOnly ? { identityOnly } : {}),
    ...(plain.initialStringKeys ? { initialStringKeys: plain.initialStringKeys } : {}),
    properties: [
      ...methodProperties(name, methods, enumerable),
      ...(plain.constants ?? []),
      ...(tagged ? [toStringTag(name)] : []),
    ],
  };
  const callables = methods.map(([method, length, requires], index): NativeRealmIntrinsic => {
    const methodId = methodIds[index]!;
    return {
      ...callable(
        methodId,
        method,
        length,
        `${name}.${method}`,
        requires,
        [],
        false,
        nativeMethods === undefined || nativeMethods.includes(method) ? "native" : "unavailable",
      ),
      heldWith: methodId,
    };
  });
  return [object, ...callables];
}
/** The Script realm's global object. Unmodelled own keys still use the identity-only guard. */
export const GLOBAL_OBJECT_ID = "%GlobalObject%";
// (#8213) These rows supply the function values. A call through an alias of an "unavailable" one aborts.
// Each is held alone, so a program that reads none of them carries none.
const globalFunctions = [
  callable("%eval%", "eval", 1, "eval", ["PerformEval"]),
  callable("%parseInt%", "parseInt", 2, "parseInt", ["ToString", "ToInt32"]),
  callable("%parseFloat%", "parseFloat", 1, "parseFloat", ["ToString"]),
  ...GLOBAL_NUMBER_PREDICATES.map((name) =>
    callable(intrinsicId(name), name, 1, name, ["ToNumber"], [], false, "native"),
  ),
].map((row) => ({ ...row, heldWith: row.id }));
export const GLOBAL_FUNCTION_IDS: ReadonlyMap<string, string> = new Map(
  globalFunctions.map((row) => [row.callable!.initialName, row.id]),
);
const globalValueProperties = [
  data("NaN", { kind: "number", value: NaN }, false, false),
  data("Infinity", { kind: "number", value: Infinity }, false, false),
  data("undefined", { kind: "undefined" }, false, false),
  reference("Function", "%Function%"),
  reference(JSON_OBJECT.name, intrinsicId(JSON_OBJECT.name)),
  ...Array.from(GLOBAL_FUNCTION_IDS, ([name, id]) => reference(name, id)),
];
const globalObjectRow: NativeRealmIntrinsic = {
  id: GLOBAL_OBJECT_ID,
  heldWith: GLOBAL_OBJECT_ID,
  identityOnly: globalValueProperties.map(({ key }) => key.value),
  aliases: [GLOBAL_OBJECT_ID],
  prototype: objectPrototype,
  extensible: true,
  immutablePrototype: false,
  constructible: false,
  normativeOptional: false,
  legacy: false,
  properties: globalValueProperties,
};
/**
 * (#8572) §19.2.6, (#8612) Annex B §B.2.1: the global object's functions of a string, each held alone.
 * {@link globalValueProperties} omits them: a bare name reads the intrinsic, so a write of the property has to abort
 * until bare names follow it (#8679).
 */
const globalFunctionRows = (names: readonly string[], legacy: boolean): NativeRealmIntrinsic[] =>
  names.map((name) => {
    const id = intrinsicId(name);
    return { ...callable(id, name, 1, name, ["ToString"], [], false, "native", legacy), heldWith: id };
  });
/**
 * (#7354 G1) §20.5.1-20.5.3, §20.5.6, (#8096) §20.5.7, (#8459) SuppressedError: a constructor
 * ({@link errorParameters}; own `prototype` read only; every other one's [[Prototype]] is %Error%)
 * and its prototype object (`constructor`, `name`, `message` "", and Error.prototype's `toString`; [[Prototype]]
 * %Object.prototype% for Error.prototype, %Error.prototype% for the others).
 */
function errorRows(name: NativeErrorConstructor): NativeRealmIntrinsic[] {
  const id = `%${name}%`,
    prototype = `%${name}.prototype%`,
    base = name === "Error",
    { length, requires } = errorParameters(name);
  const ctor = callable(
    id,
    name,
    length,
    name,
    requires,
    [reference("prototype", prototype, false, false), ...(base ? methodProperties(name, isError) : [])],
    true,
    "native",
  );
  const family: NativeRealmIntrinsic[] = [
    { ...ctor, aliases: [id, name], ...(base ? {} : { prototype: "%Error%" }) },
    {
      id: prototype,
      aliases: [prototype],
      prototype: base ? objectPrototype : "%Error.prototype%",
      extensible: true,
      immutablePrototype: false,
      constructible: false,
      normativeOptional: false,
      legacy: false,
      properties: [
        reference("constructor", id),
        data("message", { kind: "string", value: "" }),
        data("name", { kind: "string", value: name }),
        ...(base ? methodProperties("Error.prototype", [errorToString]) : []),
      ],
    },
    ...(base ? members("Error.prototype", [errorToString]) : []),
  ];
  // (#8353) The static is held on its own: only a program that reaches it holds its function object.
  const statics = base ? members(name, isError) : [];
  return [
    ...family.map((row) => ({ ...row, heldWith: id })),
    ...statics.map((row) => ({ ...row, heldWith: row.id })),
    ...(base ? ERROR_STACK_ROWS : []),
  ];
}
/** (#7350 B3a) §21.1.2: the Number value properties the realm models, each {!w, !e, !c}. */
const NUMBER_CONSTANTS: readonly (readonly [name: string, value: number])[] = [
  ["MAX_VALUE", Number.MAX_VALUE],
  ["MIN_VALUE", Number.MIN_VALUE],
  ["NaN", NaN],
  ["NEGATIVE_INFINITY", -Infinity],
  ["POSITIVE_INFINITY", Infinity],
  ["EPSILON", Number.EPSILON],
  ["MAX_SAFE_INTEGER", Number.MAX_SAFE_INTEGER],
  ["MIN_SAFE_INTEGER", Number.MIN_SAFE_INTEGER],
];
/**
 * (#7350 B3b-0) Each wrapper family's statics (§22.1.2, §21.1.2; Boolean has none) and prototype methods (§22.1.3,
 * §21.1.3, §20.3.3; String's Annex B.2.2 methods in `legacy`). `Number.parseFloat` / `parseInt` are the global
 * functions (§21.1.2.12-13), rows once those are.
 */
const WRAPPER_MEMBERS: Readonly<
  Record<
    NativeWrapperConstructor,
    { statics: readonly Method[]; methods: readonly Method[]; legacy: readonly Method[] }
  >
> = {
  String: {
    statics: [
      ["fromCharCode", 1, ["ToUint16"]],
      ["fromCodePoint", 1, ["ToNumber", "IsIntegralNumber", "UTF16EncodeCodePoint"]],
      ["raw", 1, ["ToObject", "LengthOfArrayLike", "ToString"]],
    ],
    methods: [
      ["at", 1, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity"]],
      ["charAt", 1, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity"]],
      ["charCodeAt", 1, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity"]],
      ["codePointAt", 1, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity", "CodePointAt"]],
      ["concat", 1, ["RequireObjectCoercible", "ToString"]],
      ["endsWith", 1, ["RequireObjectCoercible", "ToString", "IsRegExp", "ToIntegerOrInfinity"]],
      ["includes", 1, ["RequireObjectCoercible", "ToString", "IsRegExp", "ToIntegerOrInfinity", "StringIndexOf"]],
      ["indexOf", 1, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity", "StringIndexOf"]],
      ["isWellFormed", 0, ["RequireObjectCoercible", "ToString", "IsStringWellFormedUnicode"]],
      [
        "lastIndexOf",
        1,
        ["RequireObjectCoercible", "ToString", "ToNumber", "ToIntegerOrInfinity", "StringLastIndexOf"],
      ],
      ["localeCompare", 1, ["RequireObjectCoercible", "ToString"]],
      ["match", 1, ["RequireObjectCoercible", "GetMethod", "ToString", "RegExpCreate", "Invoke"]],
      ["matchAll", 1, ["RequireObjectCoercible", "IsRegExp", "GetMethod", "ToString", "RegExpCreate", "Invoke"]],
      ["normalize", 0, ["RequireObjectCoercible", "ToString"]],
      ["padEnd", 1, ["RequireObjectCoercible", "StringPaddingBuiltinsImpl"]],
      ["padStart", 1, ["RequireObjectCoercible", "StringPaddingBuiltinsImpl"]],
      ["repeat", 1, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity"]],
      ["replace", 2, ["RequireObjectCoercible", "GetMethod", "ToString", "StringIndexOf", "GetSubstitution"]],
      [
        "replaceAll",
        2,
        ["RequireObjectCoercible", "IsRegExp", "GetMethod", "ToString", "StringIndexOf", "GetSubstitution"],
      ],
      ["search", 1, ["RequireObjectCoercible", "GetMethod", "ToString", "RegExpCreate", "Invoke"]],
      ["slice", 2, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity"]],
      ["split", 2, ["RequireObjectCoercible", "GetMethod", "ToString", "ToUint32", "CreateArrayFromList"]],
      ["startsWith", 1, ["RequireObjectCoercible", "ToString", "IsRegExp", "ToIntegerOrInfinity"]],
      ["substring", 2, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity"]],
      ["toLocaleLowerCase", 0, ["RequireObjectCoercible", "ToString", "TransformCase"]],
      ["toLocaleUpperCase", 0, ["RequireObjectCoercible", "ToString", "TransformCase"]],
      ["toLowerCase", 0, ["RequireObjectCoercible", "ToString", "StringToCodePoints"]],
      ["toString", 0, ["ThisStringValue"]],
      ["toUpperCase", 0, ["RequireObjectCoercible", "ToString", "StringToCodePoints"]],
      ["toWellFormed", 0, ["RequireObjectCoercible", "ToString", "CodePointAt"]],
      ["trim", 0, ["TrimString"]],
      ["trimEnd", 0, ["TrimString"]],
      ["trimStart", 0, ["TrimString"]],
      ["valueOf", 0, ["ThisStringValue"]],
    ],
    legacy: [
      ["substr", 2, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity"]],
      ...STRING_HTML_METHOD_NAMES.map(
        (name): Method => [name, STRING_HTML_METHODS[name].attribute === undefined ? 0 : 1, ["CreateHTML"]],
      ),
    ],
  },
  Number: {
    statics: [
      ["isFinite", 1, ["IsFinite"]],
      ["isInteger", 1, ["IsIntegralNumber"]],
      ["isNaN", 1, ["IsNaN"]],
      ["isSafeInteger", 1, ["IsIntegralNumber"]],
    ],
    methods: [
      ["toExponential", 1, ["ThisNumberValue", "ToIntegerOrInfinity", "RangeError"]],
      ["toFixed", 1, ["ThisNumberValue", "ToIntegerOrInfinity", "RangeError"]],
      ["toLocaleString", 0, ["ThisNumberValue"]],
      ["toPrecision", 1, ["ThisNumberValue", "ToIntegerOrInfinity", "RangeError"]],
      ["toString", 1, ["ThisNumberValue", "ToIntegerOrInfinity", "RangeError", "Number::toString"]],
      ["valueOf", 0, ["ThisNumberValue"]],
    ],
    legacy: [],
  },
  Boolean: {
    statics: [],
    methods: [
      ["toString", 0, ["ThisBooleanValue"]],
      ["valueOf", 0, ["ThisBooleanValue"]],
    ],
    legacy: [],
  },
};
const arrayStatics: readonly Method[] = [
  ["from", 1, ["IsConstructor", "GetMethod", "CreateDataPropertyOrThrow"]],
  ["fromAsync", 1, ["IsConstructor", "GetMethod", "CreateDataPropertyOrThrow", "NewPromiseCapability"]],
  ["isArray", 1, ["IsArray"]],
  ["of", 0, ["IsConstructor", "CreateDataPropertyOrThrow"]],
];
/** (#7352) §23.1.3: Array.prototype's methods (`@@iterator` and `@@unscopables` aside), each `unavailable`. */
const arrayMethods: readonly Method[] = (
  [
    ["at", 1],
    ["concat", 1],
    ["copyWithin", 2],
    ["entries", 0],
    ["every", 1],
    ["fill", 1],
    ["filter", 1],
    ["find", 1],
    ["findIndex", 1],
    ["findLast", 1],
    ["findLastIndex", 1],
    ["flat", 0],
    ["flatMap", 1],
    ["forEach", 1],
    ["includes", 1],
    ["indexOf", 1],
    ["join", 1],
    ["keys", 0],
    ["lastIndexOf", 1],
    ["map", 1],
    ["pop", 0],
    ["push", 1],
    ["reduce", 1],
    ["reduceRight", 1],
    ["reverse", 0],
    ["shift", 0],
    ["slice", 2],
    ["some", 1],
    ["sort", 1],
    ["splice", 2],
    ["toLocaleString", 0],
    ["toReversed", 0],
    ["toSorted", 1],
    ["toSpliced", 2],
    ["toString", 0],
    ["unshift", 1],
    ["values", 0],
    ["with", 2],
  ] as const
).map(([name, length]): Method => [name, length, ["ToObject", "LengthOfArrayLike"]]);
/**
 * (#7354 G1) The values a Prepared realm can hold, in the order the realm's `js.object.intrinsic(selector)` numbers
 * them: the native Object.prototype methods, the Error constructors, `Error.prototype.toString`, (#7350 B3a) the
 * wrapper constructors, (#7609) the global object, (#7561) the wrappers' prototype objects and those prototypes'
 * methods, (#7352) `Array`, its prototype, `Array.isArray` and Array.prototype's methods, (#7574) `Object`, the realm's
 * root and the root's methods held with `Object`, (#7580) the statics it holds as values, (#7557) `Function`, every
 * function's prototype and Function.prototype's methods held by name, (#7732) `BigInt`, its prototype and the
 * prototype's native methods. Positional: new rows are appended.
 */
/** Own read-only key installed by the realm for sloppy plain functions. */
export const SLOPPY_FUNCTION_OWN_CALLER_KEY = "caller";

/** (#8586) Their selectors stand past the second Object selector (`NATIVE_INTRINSIC_SELECTORS`), unlike Promise's others. */
const KEYED_COMBINATOR_IDS: readonly string[] = KEYED_COMBINATORS.map((name) => realmMethodId("Promise", name));
const dataViewMethodId = (name: DataViewMethod): string => realmMethodId("DataView.prototype", name);
/** The DataView methods that came after the first selectors were fixed: they are appended, not inserted. */
const isAppendedViewMethod = (name: DataViewMethod): boolean => name.endsWith("Float16") || accessesBigIntElement(name);
const originalValueIntrinsics: readonly string[] = [
  ...OBJECT_QUERY_METHODS.map((name) => realmMethodId("Object.prototype", name)),
  ...ES5_ERROR_CONSTRUCTORS.map((name) => `%${name}%`),
  realmMethodId("Error.prototype", errorToString[0]),
  ...NATIVE_WRAPPER_CONSTRUCTORS.map((name) => `%${name}%`),
  GLOBAL_OBJECT_ID,
  ...NATIVE_WRAPPER_CONSTRUCTORS.map((name) => `%${name}.prototype%`),
  ...NATIVE_WRAPPER_CONSTRUCTORS.flatMap((name) =>
    [...WRAPPER_MEMBERS[name].methods, ...WRAPPER_MEMBERS[name].legacy].map(([method]) =>
      realmMethodId(`${name}.prototype`, method),
    ),
  ),
  "%Array%",
  "%Array.prototype%",
  ...ARRAY_STATICS.filter((name) => name !== "fromAsync").map((name) => realmMethodId("Array", name)),
  ...arrayMethods.map(([method]) => realmMethodId("Array.prototype", method)),
  "%Object%",
  OBJECT_PROTOTYPE_ID,
  ...NATIVE_OBJECT_PROTOTYPE_CONVERSIONS.map((name) => realmMethodId("Object.prototype", name)),
  ...HELD_OBJECT_STATICS.filter((name) => !(APPENDED_OBJECT_STATICS as readonly string[]).includes(name)).map((name) =>
    realmMethodId("Object", name),
  ),
  "%Function%",
  functionPrototype,
  ...NATIVE_PROTOTYPE_METHODS["Function.prototype"].map((name) => realmMethodId("Function.prototype", name)),
  DATE_ID,
  DATE_PROTOTYPE_ID,
  ...DATE_TIME_METHODS.map((name) => realmMethodId("Date.prototype", name)),
  MATH_ID,
  // (#7557) The first Math methods the realm called natively keep their selectors; the other members follow, appended.
  ...(["pow", ...MATH_EXTREMA_NAMES] as const).map((name) => realmMethodId("Math", name)),
  DATE_NOW_ID,
  DATE_UTC_ID,
  ...NATIVE_STRING_STATICS.map((name) => realmMethodId("String", name)),
  ...plainObjectIds(JSON_OBJECT),
  BIGINT_ID,
  BIGINT_PROTOTYPE_ID,
  ...BIGINT_PROTOTYPE_METHODS.map((name) => realmMethodId("BigInt.prototype", name)),
  REGEXP_ID,
  REGEXP_PROTOTYPE_ID,
  REGEXP_TEST_ID,
  REGEXP_EXEC_ID,
  ...plainObjectIds(CONSOLE),
  ...REGEXP_GETTER_IDS,
  ...KEYED_COLLECTIONS.flatMap((collection) => collectionRows(collection).map(({ id }) => id)),
  SYMBOL_ID,
  SYMBOL_PROTOTYPE_ID,
  ...SYMBOL_PROTOTYPE_METHODS.map((name) => realmMethodId("Symbol.prototype", name)),
  SYMBOL_DESCRIPTION_GETTER_ID,
  ...BUFFER_CONSTRUCTORS.flatMap((name) => [intrinsicId(name), `%${name}.prototype%`]),
  ...BUFFER_GETTER_IDS,
  ...DATA_VIEW_METHODS.filter((name) => !isAppendedViewMethod(name)).map(dataViewMethodId),
  ...TYPED_ARRAY_ROW_IDS,
  ...plainObjectIds(REFLECT),
  ...GENERATOR_OBJECT_IDS,
  ...GENERATOR_METHOD_IDS,
  ...promiseRows().flatMap(({ id }) => (KEYED_COMBINATOR_IDS.includes(id) ? [] : [id])),
];
/** (#7350 B3b-0) §22.1.3, §21.1.3, §20.3.3: a wrapper prototype's primitive value. */
const WRAPPER_PRIMITIVE_DATA: Readonly<Record<NativeWrapperConstructor, string | number | boolean>> = {
  String: "",
  Number: 0,
  Boolean: false,
};
/** (#8129) §22.1.3.36: String.prototype[@@iterator], which creates a String iterator; its key is `withSymbolKeys`'. */
const STRING_ITERATOR = callable(
  STRING_ITERATOR_ID,
  "[Symbol.iterator]",
  0,
  "String.prototype[@@iterator]",
  ["RequireObjectCoercible", "ToString", "CreateStringIterator"],
  [],
  false,
  "native",
);
/** (#7350 B3b-0) Annex B.2.2.15-16: `trimLeft` / `trimRight` are `trimStart` / `trimEnd` themselves. */
const STRING_TRIM_ALIASES: readonly (readonly [name: string, target: string])[] = [
  ["trimLeft", "trimStart"],
  ["trimRight", "trimEnd"],
];
const WRAPPER_REQUIRES: Readonly<Record<NativeWrapperConstructor, readonly string[]>> = {
  String: ["ToString", "SymbolDescriptiveString", "StringCreate", "GetPrototypeFromConstructor"],
  Number: ["ToNumeric", "OrdinaryCreateFromConstructor"],
  Boolean: ["ToBoolean", "OrdinaryCreateFromConstructor"],
};
/**
 * (#7350 B3a, B3b-0) §22.1.1-3, §21.1.1-3, §20.3.1-3, in `errorRows`' shape: a wrapper constructor (length 1; its
 * statics, own `prototype` {!w, !e, !c}, and Number's value properties), its prototype object (the primitive data,
 * `constructor` and the methods; [[Prototype]] %Object.prototype%) and one row per static and method. The constructor
 * stays identity-only: a realm models it, Number's constants and predicates, String.fromCharCode and `prototype`. (#7561)
 * Each row is held on its own (`heldWith` itself), so a realm holds the members its program reaches.
 */
function wrapperRows(name: NativeWrapperConstructor): NativeRealmIntrinsic[] {
  const id = `%${name}%`,
    prototype = `%${name}.prototype%`,
    { statics, methods, legacy } = WRAPPER_MEMBERS[name];
  const numberData = (rows: typeof NUMBER_CONSTANTS) =>
    name === "Number" ? rows.map(([key, value]) => data(key, { kind: "number", value }, false, false)) : [];
  const modelled = numberData(NUMBER_CONSTANTS);
  const ctor = callable(
    id,
    name,
    1,
    name,
    WRAPPER_REQUIRES[name],
    [...modelled, ...methodProperties(name, statics), reference("prototype", prototype, false, false)],
    true,
    "native",
  );
  const identity = [
    "length",
    "name",
    ...modelled.map((property) => property.key.value),
    ...(name === "String" ? NATIVE_STRING_STATICS : []),
    ...(name === "Number" ? NUMBER_PREDICATES : []),
    "prototype",
  ];
  return [
    { ...ctor, aliases: [id, name], identityOnly: identity },
    familyPrototype(name, { primitiveData: WRAPPER_PRIMITIVE_DATA[name] }, [
      // (#7561) §22.1.3: String.prototype is a String exotic object, so it owns StringCreate's `length` (0).
      ...(name === "String" ? [data("length", { kind: "number", value: 0 }, false, false)] : []),
      reference("constructor", id),
      ...methodProperties(`${name}.prototype`, methods),
      ...methodProperties(`${name}.prototype`, legacy).map(legacyProperty),
      ...(name === "String" ? STRING_TRIM_ALIASES : []).map(([alias, target]) =>
        legacyProperty(reference(alias, realmMethodId("String.prototype", target))),
      ),
    ]),
    ...members(name, statics),
    ...members(`${name}.prototype`, methods),
    ...members(`${name}.prototype`, legacy, true),
    ...(name === "String" ? [STRING_ITERATOR] : []),
  ].map((row) => ({ ...row, heldWith: row.id }));
}
/** The constructor `name`'s prototype object (`%name.prototype%`, [[Prototype]] %Object.prototype%). */
function familyPrototype(
  name: string,
  exotic: Pick<NativeRealmIntrinsic, "primitiveData" | "array">,
  properties: readonly NativeRealmProperty[],
): NativeRealmIntrinsic {
  const id = `%${name}.prototype%`;
  return {
    id,
    aliases: [id],
    prototype: objectPrototype,
    extensible: true,
    immutablePrototype: false,
    constructible: false,
    normativeOptional: false,
    legacy: false,
    ...exotic,
    ...(name === "String" ? { guarded: ["charCodeAt", "slice", "indexOf"] } : {}),
    properties,
  };
}
/**
 * The identity-only constructor `name` of a family whose prototype is {@link familyPrototype}'s, with its `statics`.
 * Its initial name is its path's last part (`Collator` for `Intl.Collator`).
 */
function familyConstructor(name: string, length: number, requires: readonly string[], statics: readonly Method[] = []) {
  const [id, prototype] = [intrinsicId(name), reference("prototype", `%${name}.prototype%`, false, false)];
  const initialName = name.slice(name.lastIndexOf(".") + 1);
  return {
    ...callable(
      id,
      initialName,
      length,
      name,
      requires,
      [prototype, ...methodProperties(name, statics)],
      true,
      "native",
    ),
    aliases: [id, name],
    identityOnly: ["length", "name", "prototype"],
  };
}
/**
 * (#7352) §23.1.1-3, in `wrapperRows`' shape: the Array constructor (length 1, identity-only: `length`, `name`,
 * `isArray` and `prototype`), %Array.prototype% (itself an array: its own `length` 0, writable and not configurable,
 * then `constructor` and the methods) and one row per static and method, each held on its own.
 */
function arrayRows(): NativeRealmIntrinsic[] {
  const id = "%Array%";
  const ctor = callable(
    id,
    "Array",
    1,
    "Array",
    ["ArrayCreate", "GetPrototypeFromConstructor", "CreateDataPropertyOrThrow"],
    [...methodProperties("Array", arrayStatics), reference("prototype", "%Array.prototype%", false, false)],
    true,
    "native",
  );
  return [
    { ...ctor, aliases: [id, "Array"], identityOnly: ["length", "name", ...ARRAY_STATICS, "prototype"] },
    familyPrototype("Array", { array: true }, [
      data("length", { kind: "number", value: 0 }, true, false),
      reference("constructor", id),
      ...methodProperties("Array.prototype", arrayMethods),
    ]),
    ...members("Array", arrayStatics),
    ...members("Array.prototype", arrayMethods),
    // (#8547) §23.1.3.41: an object without a prototype, `true` under each method that no `with` scope shows.
    {
      id: ARRAY_UNSCOPABLES_ID,
      aliases: [ARRAY_UNSCOPABLES_ID],
      prototype: null,
      extensible: true,
      immutablePrototype: false,
      constructible: false,
      normativeOptional: false,
      legacy: false,
      properties: ARRAY_UNSCOPABLES.map((name) => data(name, { kind: "boolean", value: true }, true, true, true)),
    },
  ].map((row) => ({ ...row, heldWith: row.id }));
}
function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
/** Date prototype entries remain visible to the catalog even when their algorithms are unmodelled. */
function dateRows(): NativeRealmIntrinsic[] {
  const time: readonly Method[] = DATE_TIME_METHODS.map((name) =>
    name === "setTime" ? [name, 1, ["ThisTimeValue", "ToNumber", "TimeClip"]] : [name, 0, ["ThisTimeValue"]],
  );
  const other: readonly Method[] = [
    ...[
      "getDate",
      "getDay",
      "getFullYear",
      "getHours",
      "getMilliseconds",
      "getMinutes",
      "getMonth",
      "getSeconds",
      "getTimezoneOffset",
      "getUTCDate",
      "getUTCDay",
      "getUTCFullYear",
      "getUTCHours",
      "getUTCMilliseconds",
      "getUTCMinutes",
      "getUTCMonth",
      "getUTCSeconds",
      "toDateString",
      "toISOString",
      "toLocaleDateString",
      "toLocaleString",
      "toLocaleTimeString",
      "toString",
      "toTimeString",
      "toUTCString",
      "toTemporalInstant",
    ].map((name): Method => [name, 0, ["ThisTimeValue"]]),
    ...Object.entries(DATE_COMPONENT_SETTERS).map(
      ([name, { count }]): Method => [name, count, ["ThisTimeValue", "ToNumber", "TimeClip"]],
    ),
    ["toJSON", 1, ["ToObject", "ToPrimitive", "Invoke"]],
  ];
  const statics: readonly Method[] = [
    [DATE_NOW_METHOD, 0, ["CurrentTime"]],
    [DATE_PARSE_METHOD, 1, ["ToString", "ParseDateTime"]],
    [DATE_UTC_METHOD, DATE_UTC_DEFAULTS.length, ["ToNumber", "MakeDay", "MakeTime", "TimeClip"]],
  ];
  const legacy: readonly Method[] = [
    ["getYear", 0, ["ThisTimeValue"]],
    ["setYear", 1, ["ThisTimeValue", "ToNumber", "TimeClip"]],
  ];
  const prototype = familyPrototype("Date", {}, [
    reference("constructor", DATE_ID),
    ...methodProperties("Date.prototype", [...time, ...other]),
    ...methodProperties("Date.prototype", legacy).map(legacyProperty),
    legacyProperty(reference("toGMTString", realmMethodId("Date.prototype", "toUTCString"))),
  ]);
  const keys = prototype.properties.map(({ key }) => key.value);
  return [
    {
      ...familyConstructor("Date", 7, ["TimeClip"], statics),
      knownStringShape: true as const,
      identityOnly: ["length", "name", "prototype", DATE_NOW_METHOD, DATE_UTC_METHOD, DATE_PARSE_METHOD],
    },
    {
      ...prototype,
      knownStringShape: true as const,
      identityOnly: keys,
      initialStringKeys: keys,
    },
    ...members("Date", statics),
    ...members("Date.prototype", time),
    ...members("Date.prototype", other),
    ...members("Date.prototype", legacy, true),
  ].map((row) => ({ ...row, heldWith: row.id }));
}
/** A family's rows (`dateRows`' shape): an identity-only constructor, a tagged prototype, their members, `getters`. */
function familyRows(
  name: "BigInt" | "Symbol" | "Promise" | DisposableStackName | WeakHolderName | `Intl.${IntlServiceName}`,
  length: number,
  requires: readonly string[],
  statics: readonly Method[],
  methods: readonly Method[],
  getters: readonly (readonly [name: string, id: string, requires: readonly string[]])[] = [],
): NativeRealmIntrinsic[] {
  const [id, prototype] = [`%${name}%`, `${name}.prototype`];
  return [
    familyConstructor(name, length, requires, statics),
    familyPrototype(name, {}, [
      reference("constructor", id),
      ...methodProperties(prototype, methods),
      ...getters.map(([getter, getterId]) => accessor(getter, getterId)),
      toStringTag(name),
    ]),
    ...members(name, statics),
    ...members(prototype, methods),
    ...getters.map(([getter, getterId, needs]) =>
      accessorFunction("get", getterId, getter, `${prototype}.${getter}`, needs, "native"),
    ),
  ].map((row) => ({ ...row, heldWith: row.id }));
}
/**
 * ECMA-402 §8: %Intl%, holding each service constructor (`intl-services.ts`) in `familyRows`' shape; its bound
 * function's accessor is the service's getter. Every Intl row comes with the namespace. Where the current ECMA-402
 * gives the namespace or a prototype more keys than the realm models, a read of one of them aborts (`regexpRows`).
 */
function intlRows(): NativeRealmIntrinsic[] {
  const modelled = INTL_SERVICES.map(({ name }) => name);
  const namespace = plainObjectRows({
    name: INTL_NAMESPACE,
    methods: [],
    constants: INTL_SERVICES.map(({ name }) => reference(name, intrinsicId(intlServicePath(name)))),
    identityOnly: modelled,
    initialStringKeys: INTL_KEYS,
    tagged: true,
  });
  const services = INTL_SERVICES.flatMap((service) => {
    const getter = [service.bound, intlBoundGetterId(service), ["RequireInternalSlot", "BoundFunctionCreate"]] as const;
    const [ctor, prototype, ...rows] = familyRows(
      intlServicePath(service.name),
      INTL_SERVICE_LENGTH,
      INTL_SERVICE_REQUIRES,
      INTL_SERVICE_STATICS,
      service.methods,
      [getter],
    );
    const keys = prototype!.properties.flatMap(({ key }) => (key.kind === "string" ? [key.value] : []));
    return [
      { ...ctor!, identityOnly: [...ctor!.identityOnly!, ...INTL_SERVICE_STATICS.map(([key]) => key)] },
      service.unmodelled.length === 0
        ? prototype!
        : { ...prototype!, identityOnly: keys, initialStringKeys: [...keys, ...service.unmodelled] },
      ...rows,
    ];
  });
  // No service function has an algorithm yet: each is a function object whose call is the realm's named abort.
  return [...namespace, ...services].map((row) => ({
    ...row,
    heldWith: INTL_ID,
    ...(row.callable && { callable: { ...row.callable, implementation: "unavailable" as const } }),
  }));
}
/** (#8040) §27.2's rows, (#8091) the native statics modelled; (#8071) the anonymous built-ins no property reaches. */
function promiseRows(): NativeRealmIntrinsic[] {
  const [ctor, ...rows] = familyRows(...PROMISE_FAMILY);
  return [
    { ...ctor!, identityOnly: [...ctor!.identityOnly!, ...NATIVE_PROMISE_STATICS] },
    ...rows,
    ...abstractFunctionRows(PROMISE_ABSTRACT_FUNCTIONS, "Promise"),
  ];
}
/** (#8071) The rows of anonymous built-ins no property reaches, (#8333) Await's closures' among them. */
function abstractFunctionRows(
  functions: Readonly<Record<string, { readonly id: string; readonly length: number }>>,
  owner: string,
): NativeRealmIntrinsic[] {
  return Object.entries(functions).map(([kind, { id, length }]) => ({
    ...callable(id, kind, length, `${owner} ${kind} functions`, [], [], false, "native"),
    heldWith: id,
  }));
}
/** (#8565, #8898) A stack constructor and its prototype. */
function disposableStackRows(family: DisposableStackFamily): NativeRealmIntrinsic[] {
  const { name, rows, getter } = DISPOSABLE_STACKS[family];
  const disposed = ["disposed", getter, ["RequireInternalSlot"]] as const;
  return familyRows(name, 0, ["OrdinaryCreateFromConstructor", "NewDisposeCapability"], [], rows, [disposed]);
}
/** (#7732) §21.2.1-3: BigInt (length 1) and %BigInt.prototype%. */
function bigintRows(): NativeRealmIntrinsic[] {
  const [ctor, ...rows] = familyRows(
    "BigInt",
    1,
    ["ToPrimitive", "NumberToBigInt", "ToBigInt"],
    [
      ["asUintN", 2, ["ToIndex", "ToBigInt"]],
      ["asIntN", 2, ["ToIndex", "ToBigInt"]],
    ],
    [
      ["toLocaleString", 0, ["ThisBigIntValue"]],
      ["toString", 0, ["ThisBigIntValue", "ToIntegerOrInfinity", "RangeError", "BigInt::toString"]],
      ["valueOf", 0, ["ThisBigIntValue"]],
    ],
  );
  // The row lists every own property of %BigInt%, so the realm models it whole.
  const { identityOnly: _whole, ...bigint } = ctor!;
  return [bigint, ...rows];
}
/** Initial own-key order of %Symbol% after its methods, independent of the carrier IDs. */
const SYMBOL_VALUE_KEYS = [
  "asyncIterator",
  "hasInstance",
  "isConcatSpreadable",
  "iterator",
  "match",
  "matchAll",
  "replace",
  "search",
  "species",
  "split",
  "toPrimitive",
  "toStringTag",
  "unscopables",
  "dispose",
  "asyncDispose",
] as const satisfies readonly WellKnownSymbolName[];

/** §20.4.1-3. The constructor's own keys are complete. Its prototype still lacks @@toPrimitive. */
function symbolRows(): NativeRealmIntrinsic[] {
  const [ctor, ...rows] = familyRows(
    "Symbol",
    0,
    ["ToString"],
    [
      ["for", 1, ["ToString", "GlobalSymbolRegistry"]],
      ["keyFor", 1, ["GlobalSymbolRegistry"]],
    ],
    [
      ["toString", 0, ["ThisSymbolValue", "SymbolDescriptiveString"]],
      ["valueOf", 0, ["ThisSymbolValue"]],
    ],
    [["description", SYMBOL_DESCRIPTION_GETTER_ID, ["ThisSymbolValue"]]],
  );
  const { identityOnly: _whole, ...symbol } = ctor!;
  const constants = SYMBOL_VALUE_KEYS.map((name) =>
    data(name, { kind: "well-known-symbol", id: WELL_KNOWN_SYMBOL_IDS[name] }, false, false),
  );
  return [{ ...symbol, properties: [...symbol.properties, ...constants] }, ...rows];
}

/** RegExp identities used by native pattern allocation and ordinary method lookup. */
function regexpRows(): NativeRealmIntrinsic[] {
  // (#8150) §22.2.5 and the legacy statics: the row lists every own property of %RegExp%, so the realm models it whole.
  const { identityOnly: _whole, ...ctor } = familyConstructor(
    "RegExp",
    2,
    ["RegExpAlloc", "RegExpInitialize"],
    regexpStatics,
  );
  const legacy = REGEXP_LEGACY_STATICS.map(([name, settable]) =>
    accessor(name, regexpLegacyId("get", name), settable ? regexpLegacyId("set", name) : undefined),
  );
  const keys = ["constructor", ...regexpMethods.map(([name]) => name), ...REGEXP_ACCESSORS, REGEXP_COMPILE_METHOD];
  const methods = [...regexpMethods, regexpCompileMethod];
  return [
    { ...ctor, properties: [...ctor.properties, ...legacy] },
    ...REGEXP_LEGACY_STATICS.flatMap(([name, settable]) => [
      accessorFunction("get", regexpLegacyId("get", name), name, `RegExp.${name}`, ["GetLegacyRegExpStaticProperty"]),
      ...(settable
        ? [
            accessorFunction("set", regexpLegacyId("set", name), name, `RegExp.${name}`, [
              "SetLegacyRegExpStaticProperty",
            ]),
          ]
        : []),
    ]),
    {
      ...familyPrototype("RegExp", {}, [
        reference("constructor", REGEXP_ID),
        ...methodProperties("RegExp.prototype", regexpMethods),
        ...REGEXP_SYMBOL_METHODS.map(({ id, key }) => symbolKeyed(reference("", id), key)),
        ...REGEXP_ACCESSORS.map((name) => accessor(name, regexpGetterId(name))),
        // Behind the accessors, as its own keys were listed before a program could call it.
        ...methodProperties("RegExp.prototype", [regexpCompileMethod]).map(legacyProperty),
      ]),
      identityOnly: keys,
      // (#7807) §22.2.6 and B.2.4: a string key outside this set is no own property, so a read of it
      // (`hasOwnProperty`) follows the real [[Prototype]] link to %Object.prototype%.
      initialStringKeys: keys,
      // The IR answers `exec`, `constructor` and the flags without reading them (#7826 `ownProtocol`).
      guarded: ["constructor", REGEXP_TEST_METHOD, REGEXP_EXEC_METHOD, ...REGEXP_ACCESSORS],
    },
    ...members("RegExp", regexpStatics),
    ...members("RegExp.prototype", methods),
    ...REGEXP_SYMBOL_METHODS.map((m) =>
      callable(m.id, `[${m.key}]`, m.length, `RegExp.prototype [ @@${m.name} ]`, m.operations),
    ),
    ...REGEXP_ACCESSORS.map((name) =>
      accessorFunction(
        "get",
        regexpGetterId(name),
        name,
        `RegExp.prototype.${name}`,
        name === "flags" ? ["Get", "ToBoolean"] : name === "source" ? ["EscapeRegExpPattern"] : ["RegExpHasFlag"],
        "native",
      ),
    ),
  ].map((row) => ({ ...row, heldWith: row.id }));
}

/**
 * (#7933) §24.1-24.4, in `regexpRows`' shape: a keyed collection's constructor, its prototype (string keys alone: the
 * `constructor`, members and, unless weak, `size` getter) and a row per getter and member, `unavailable` if unmodelled.
 */
function collectionRows({ name, weak, members: list, aliases = [] }: KeyedCollection): NativeRealmIntrinsic[] {
  const [id, parent] = [intrinsicId(name), `${name}.prototype`];
  const methods = list.map(([member, length]): Method => [member, length, [`RequireInternalSlot:${name}Data`]]);
  const size = weak ? [] : [collectionSizeGetterId(name)];
  return [
    familyConstructor(name, 0, ["OrdinaryCreateFromConstructor", "GetIterator", "Call"]),
    familyPrototype(name, {}, [
      reference("constructor", id),
      ...methodProperties(parent, methods),
      ...aliases.map(([alias, target]) => reference(alias, realmMethodId(parent, target))),
      ...size.map((getter) => accessor("size", getter)),
      toStringTag(name),
    ]),
    ...members(parent, methods),
    ...size.map((getter) => accessorFunction("get", getter, "size", `${parent}.size`, [], "native")),
  ].map((row) => ({ ...row, heldWith: row.id }));
}
/** (#8570) §26.1-26.2: the constructors of the weak holders with their prototypes and methods. */
const weakHolderRows = (): NativeRealmIntrinsic[] =>
  WEAK_HOLDERS.flatMap(({ name, methods }) =>
    familyRows(name, 1, ["CanBeHeldWeakly", "IsCallable", "OrdinaryCreateFromConstructor"], [], methods),
  );
/** (#8039) §28.2: the Proxy constructor, without a `prototype`, `revocable` and (#8254) the revokers' algorithm. */
function proxyRows(): NativeRealmIntrinsic[] {
  const statics = methodProperties("Proxy", PROXY_STATICS);
  return [
    {
      ...callable(PROXY_ID, "Proxy", PROXY_LENGTH, "Proxy", ["ProxyCreate"], statics, true, "native"),
      aliases: [PROXY_ID, "Proxy"],
      identityOnly: ["length", "name", ...PROXY_STATICS.map(([name]) => name)],
    },
    ...members("Proxy", PROXY_STATICS),
    callable(REVOKER_ID, "revoker", 0, "Proxy revocation functions", [], [], false, "native"),
  ].map((row) => ({ ...row, heldWith: PROXY_ID }));
}
/** (#7557, #8138) %Function% or a {@link functionKindRows} constructor: its call and construction (dynamic code) refuse. */
function dynamicFunctionConstructor(id: string, name: string, prototype: string): NativeRealmIntrinsic {
  return callable(
    id,
    name,
    1,
    "CreateDynamicFunction",
    ["HostEnsureCanCompileStrings", "ParseText", "OrdinaryFunctionCreate", "MakeConstructor"],
    [reference("prototype", prototype, false, false)],
    true,
    "native",
  );
}
/** An ordinary object of the iterator families' rows: extensible, not callable, with the [[Prototype]] `prototype`. */
const ordinaryObject = (
  id: string,
  prototype: string,
  properties: readonly NativeRealmProperty[],
  initialStringKeys: readonly string[],
): NativeRealmIntrinsic => ({
  id,
  aliases: [id],
  prototype,
  extensible: true,
  immutablePrototype: false,
  constructible: false,
  normativeOptional: false,
  legacy: false,
  properties,
  initialStringKeys,
});
/**
 * (#8130, #8138, #8386, #8368) §27.6, §27.7, §27.10: the constructor `name` of one kind of function and its `prototype`,
 * the [[Prototype]] of those functions, whose own `prototype` is `instances` where they have one.
 */
function functionKindRows(name: string, instances?: string): NativeRealmIntrinsic[] {
  const [ctor, prototype] = [`%${name}%`, `%${name}.prototype%`];
  const keys = [...(instances === undefined ? [] : ["prototype"]), "constructor"];
  return [
    // (#8138) Every own key is listed. Where the realm does not hold its `constructor`, the key stays in
    // `initialStringKeys`: the kernel aborts a read of it (a partial shape's hidden key), never a miss.
    {
      ...ordinaryObject(
        prototype,
        functionPrototype,
        [
          ...(instances === undefined ? [] : [reference("prototype", instances, false)]),
          reference("constructor", ctor, false),
          toStringTag(name),
        ],
        keys,
      ),
      identityOnly: keys,
      listsEveryOwnKey: true as const,
    },
    // (#8138) Not identity-only, so a walk over its own keys (`verifyProperty`'s) is exact; %Function%'s row lists its
    // own keys whole too, but stays identity-only so that no ES5 program's output changes.
    { ...dynamicFunctionConstructor(ctor, name, prototype), prototype: "%Function%" },
  ];
}
/** (#8368) %AsyncFunction% and %AsyncFunction.prototype%. */
const asyncFunctionRows = () => functionKindRows("AsyncFunction").map((row) => ({ ...row, heldWith: row.id }));
/**
 * (#8130, #8138) §27.3, §27.5.1: %GeneratorFunction%, its `prototype`, %GeneratorFunction.prototype%, whose
 * `constructor` it is, and %GeneratorPrototype% with a row per method (each performing `requires`), which inherits
 * `iteratorPrototype`; (#8386) §27.4, §27.6.1: with the name `AsyncGenerator` the async family's alike.
 */
function generatorObjectRows(
  name: "Generator" | "AsyncGenerator",
  iteratorPrototype: string,
  requires: readonly string[],
): NativeRealmIntrinsic[] {
  const [functionProto, proto] = [`%${name}Function.prototype%`, `%${name}Prototype%`];
  const methods = GENERATOR_METHODS.map((method): Method => [method, 1, requires]);
  return [
    ...functionKindRows(`${name}Function`, proto),
    ordinaryObject(
      proto,
      iteratorPrototype,
      [
        reference("constructor", functionProto, false),
        ...methodProperties(`${name}Prototype`, methods),
        toStringTag(name),
      ],
      ["constructor", ...GENERATOR_METHODS],
    ),
    ...members(`${name}Prototype`, methods),
  ];
}
/** (#8386) §27.1.3, §27.4, §27.6.1: %AsyncIteratorPrototype%, whose one own property is @@asyncIterator, and the rows of its heirs. */
const asyncGeneratorRows = (): NativeRealmIntrinsic[] =>
  [
    ordinaryObject(
      ASYNC_ITERATOR_PROTOTYPE_ID,
      objectPrototype,
      [symbolKeyed(reference("", ASYNC_ITERATOR_PROTOTYPE_ITERATOR_ID), "Symbol.asyncIterator")],
      [],
    ),
    callable(
      ASYNC_ITERATOR_PROTOTYPE_ITERATOR_ID,
      "[Symbol.asyncIterator]",
      0,
      "%AsyncIteratorPrototype%[@@asyncIterator]",
      [],
      [],
      false,
      "native",
    ),
    ...generatorObjectRows("AsyncGenerator", ASYNC_ITERATOR_PROTOTYPE_ID, [
      "AsyncGeneratorValidate",
      "AsyncGeneratorEnqueue",
    ]),
  ].map((row) => ({ ...row, heldWith: row.id }));
/**
 * (#8038) §27.1.2 and §27.5.1, in `collectionRows`' shape: %IteratorPrototype% and %GeneratorPrototype% (the
 * [[Prototype]] of every generator function's `prototype`), and a row per method and accessor function,
 * `unavailable` if unmodelled; (#8119) the row of %IteratorPrototype%[@@iterator], its own property
 * (`withSymbolKeys`). (#8121) Every own key of both is listed, so a walk over them is exact: a read of one the realm
 * does not hold (an iterator helper no key of the program names) aborts instead of missing. (#8358) %Iterator% is
 * %IteratorPrototype%'s `constructor`, through its accessor.
 */
function generatorRows(): NativeRealmIntrinsic[] {
  const iteratorAccessor = (name: string) =>
    accessor(name, iteratorAccessorId("get", name), iteratorAccessorId("set", name));
  return [
    ordinaryObject(
      ITERATOR_PROTOTYPE_ID,
      objectPrototype,
      [
        iteratorAccessor("constructor"),
        ...methodProperties("IteratorPrototype", ITERATOR_HELPERS),
        symbolKeyed(iteratorAccessor("Symbol.toStringTag"), "Symbol.toStringTag"),
      ],
      ["constructor", ...ITERATOR_HELPERS.map(([name]) => name)],
    ),
    ...members("IteratorPrototype", ITERATOR_HELPERS),
    {
      ...callable(
        ITERATOR_ID,
        "Iterator",
        0,
        "Iterator",
        ["OrdinaryCreateFromConstructor"],
        [
          reference("prototype", ITERATOR_PROTOTYPE_ID, false, false),
          ...methodProperties("Iterator", ITERATOR_STATICS),
        ],
        true,
      ),
      initialStringKeys: ["length", "name", "prototype", ...ITERATOR_STATICS.map(([name]) => name)],
    },
    ...members("Iterator", ITERATOR_STATICS),
    ...ITERATOR_PROTOTYPE_ACCESSORS.flatMap(([name, spelled]) => [
      accessorFunction(
        "get",
        iteratorAccessorId("get", name),
        spelled,
        `%IteratorPrototype%.${name}`,
        [ITERATOR_ID],
        "native",
      ),
      accessorFunction("set", iteratorAccessorId("set", name), spelled, `%IteratorPrototype%.${name}`, [
        "SetterThatIgnoresPrototypeProperties",
      ]),
    ]),
    ...generatorObjectRows("Generator", ITERATOR_PROTOTYPE_ID, ["GeneratorValidate", "GeneratorResume"]),
    callable(
      ITERATOR_PROTOTYPE_ITERATOR_ID,
      "[Symbol.iterator]",
      0,
      "%IteratorPrototype%[@@iterator]",
      [],
      [],
      false,
      "native",
    ),
  ].map((row) => ({ ...row, heldWith: row.id }));
}
interface IteratorObjectMethods {
  readonly names?: readonly string[];
  /** What a method requires of the objects it iterates over. */
  readonly iterates?: readonly string[];
}
/**
 * (#8114) §23.1.5.2: %ArrayIteratorPrototype%, whose own properties are `next` and its @@toStringTag, and the row of
 * `next`, each held on its own; (#8126) §24.1.5.2, §24.2.5.2: %MapIteratorPrototype% and %SetIteratorPrototype% alike;
 * (#8129) §22.1.5.1: %StringIteratorPrototype% alike; (#8411) §22.2.9.2: %RegExpStringIteratorPrototype% alike;
 * (#8361) the iterators made over another, with `return`.
 */
function iteratorObjectRows(
  { prototype, tag }: IteratorObjectFamily,
  { names = ITERATOR_OBJECT_METHODS, iterates = [] }: IteratorObjectMethods = {},
): NativeRealmIntrinsic[] {
  const requires = ["RequireInternalSlot", ...iterates, "CreateIterResultObject"];
  const methods = names.map((name): Method => [name, 0, requires]);
  return [
    ordinaryObject(
      `%${prototype}%`,
      ITERATOR_PROTOTYPE_ID,
      [...methodProperties(prototype, methods), ...(tag === undefined ? [] : [toStringTag(tag)])],
      names,
    ),
    ...members(prototype, methods),
  ].map((row) => ({ ...row, heldWith: row.id }));
}
/** A buffer constructor's own row: its length, what it requires, (#8168) its statics and its aliases. */
interface BufferConstructorRow {
  readonly length: number;
  readonly requires: readonly string[];
  readonly statics?: readonly Method[];
  readonly aliases?: readonly string[];
}
/** §25.1, §25.3. Unmodelled keys belong only in initialStringKeys so reads abort instead of silently missing. */
function bufferRows(
  owner: BufferAccessorOwner,
  { length, requires, statics = [], aliases }: BufferConstructorRow,
  methods: readonly Method[] = [],
) {
  const ctor = familyConstructor(owner, length, requires, statics);
  const getter = (name: (typeof BUFFER_ACCESSORS)[BufferAccessorOwner][number] | NamedBufferAccessor) => {
    const property = accessor(name, bufferGetterId(owner, name));
    return name === "Symbol.toStringTag" ? symbolKeyed(property, name) : property;
  };
  const prototype = [
    reference("constructor", intrinsicId(owner)),
    ...BUFFER_ACCESSORS[owner].map(getter),
    ...methodProperties(`${owner}.prototype`, methods),
    ...NAMED_BUFFER_ACCESSORS[owner].map(getter),
    ...(owner === "TypedArray" ? [] : [toStringTag(owner)]),
    ...(owner === "TypedArray" ? [reference("toString", realmMethodId("Array.prototype", "toString"))] : []),
  ];
  const keys = prototype.flatMap(({ key }) => (key.kind === "string" ? [key.value] : []));
  return [
    {
      ...ctor,
      aliases: aliases ?? ctor.aliases,
      identityOnly: [...ctor.identityOnly, ...statics.map(([name]) => name)],
    },
    {
      ...familyPrototype(owner, {}, prototype),
      identityOnly: keys,
      initialStringKeys: keys,
    },
    ...[...BUFFER_ACCESSORS[owner], ...NAMED_BUFFER_ACCESSORS[owner]].map((accessorName) =>
      accessorFunction(
        "get",
        bufferGetterId(owner, accessorName),
        accessorName === "Symbol.toStringTag" ? "[Symbol.toStringTag]" : accessorName,
        `${owner}.prototype.${accessorName}`,
        accessorName === "Symbol.toStringTag" ? [] : ["RequireInternalSlot"],
        "native",
      ),
    ),
    ...members(`${owner}.prototype`, methods),
    ...members(owner, statics),
  ].map((row): NativeRealmIntrinsic => ({ ...row, heldWith: row.id }));
}
/** §25.1.6.6, §25.2.5.6: `slice`, of either buffer that owns its bytes. */
const BUFFER_SLICE: readonly Method[] = [["slice", 2, ["SpeciesConstructor", "ToNumber"]]];
/** (#8692) §25.1.6.5, (#8929) §25.2.5.3. */
const BUFFER_RESIZES = {
  ArrayBuffer: [BUFFER_RESIZE_METHODS.ArrayBuffer, 1, ["ToIndex", "HostResizeArrayBuffer"]],
  SharedArrayBuffer: [BUFFER_RESIZE_METHODS.SharedArrayBuffer, 1, ["ToIndex", "HostGrowSharedArrayBuffer"]],
} as const satisfies Record<string, Method>;
/** (#8571) §25.1.6.7-8: ArrayBufferCopyAndDetach, whose length argument is optional. */
const BUFFER_TRANSFERS: readonly Method[] = BUFFER_TRANSFER_METHODS.map((name) => [
  name,
  0,
  ["ToIndex", "ArrayBufferCopyAndDetach"],
]);
const typedArrayStatics: readonly Method[] = TYPED_ARRAY_STATICS.map((name) => [
  name,
  TYPED_ARRAY_STATIC_LENGTHS[name],
  ["IsConstructor", "TypedArrayCreate"],
]);
/** (#8332) §23.3: the statics and the prototype methods only Uint8Array has, its bytes' base64 and hex forms. */
const textForms = (lengths: Readonly<Record<string, number>>, receiver: readonly string[]): readonly Method[] =>
  Object.entries(lengths).map(([name, length]) => {
    const decoding = name.startsWith("to") ? [] : [name.endsWith("Hex") ? "FromHex" : "FromBase64"];
    return [name, length, [...receiver, ...(name.endsWith("Base64") ? ["GetOptionsObject"] : []), ...decoding]];
  });
const uint8ArrayStatics = textForms(UINT8_ARRAY_STATIC_LENGTHS, []);
const uint8ArrayMethods = textForms(UINT8_ARRAY_METHOD_LENGTHS, ["ValidateUint8Array"]);
/**
 * (#7978) §23.2.5-7: the constructor of `element`'s arrays (length 3, [[Prototype]] %TypedArray%) and its prototype
 * ([[Prototype]] %TypedArray.prototype%), both with `BYTES_PER_ELEMENT` {!w, !e, !c}; (#8332) Uint8Array's and its
 * prototype's own functions too.
 */
function elementArrayRows(element: keyof typeof ELEMENT_SIZE): NativeRealmIntrinsic[] {
  const name = `${element}Array` as const;
  const size = data("BYTES_PER_ELEMENT", { kind: "number", value: ELEMENT_SIZE[element] }, false, false);
  const [id, prototype] = [intrinsicId(name), reference("prototype", `%${name}.prototype%`, false, false)];
  const requires = ["AllocateTypedArray", "ToIndex", "IsDetachedBuffer"];
  const [statics, methods] = name === "Uint8Array" ? [uint8ArrayStatics, uint8ArrayMethods] : [[], []];
  // (#8098) Not identity-only: these are all its own keys, so a key it lacks is read on %TypedArray% (`from`).
  const own = [prototype, size, ...methodProperties(name, statics)];
  const ctor = callable(id, name, 3, name, requires, own, true, "native");
  return [
    { ...ctor, aliases: [id, name], prototype: TYPED_ARRAY_ID },
    {
      ...familyPrototype(name, {}, [
        reference("constructor", intrinsicId(name)),
        size,
        ...methodProperties(`${name}.prototype`, methods),
      ]),
      prototype: TYPED_ARRAY_PROTOTYPE_ID,
    },
    ...members(`${name}.prototype`, methods),
    ...members(name, statics),
  ].map((row) => ({ ...row, heldWith: row.id }));
}
/**
 * (#7978) §23.2.1-8: %TypedArray% (length 0, no global name; (#8098) its statics `from` and `of`; (#8108) its
 * @@species, `withSymbolKeys`) with its prototype's rows ((#8070) its methods' too), then each constructor of Number
 * elements with its prototype.
 */
const typedArrayRows = (): NativeRealmIntrinsic[] => [
  ...bufferRows(
    "TypedArray",
    { length: 0, requires: ["ThrowTypeError"], statics: typedArrayStatics, aliases: [TYPED_ARRAY_ID] },
    TYPED_ARRAY_METHODS.map((name): Method => [name, TYPED_ARRAY_METHOD_LENGTHS[name], ["ValidateTypedArray"]]),
  ),
  ...TYPED_ARRAY_ELEMENTS.flatMap(elementArrayRows),
];
/** (#8365) §25.2.3-5: SharedArrayBuffer (its @@species: `withSymbolKeys`) and its prototype. */
const sharedBufferRows = () =>
  bufferRows("SharedArrayBuffer", { length: 1, requires: ["ToIndex", "AllocateSharedArrayBuffer"] }, [
    ...BUFFER_SLICE,
    BUFFER_RESIZES.SharedArrayBuffer,
  ]);
function catalog(): readonly NativeRealmIntrinsic[] {
  const rows = withSymbolKeys([
    {
      id: objectPrototype,
      aliases: [objectPrototype, "Object.prototype"],
      prototype: null,
      extensible: true,
      immutablePrototype: true,
      constructible: false,
      normativeOptional: false,
      legacy: false,
      properties: [
        reference("constructor", "%Object%"),
        ...methodProperties("Object.prototype", objectMethods),
        {
          ...accessor(PROTO_KEY, PROTO_GETTER_ID, PROTO_SETTER_ID),
          normativeOptional: true,
          legacy: true,
        },
        ...methodProperties("Object.prototype", legacyMethods).map(legacyProperty),
      ],
    },
    callable(
      functionPrototype,
      "",
      0,
      "Function.prototype",
      [],
      [
        ...methodProperties("Function.prototype", functionMethods.slice(0, 3)),
        reference("constructor", "%Function%"),
        ...methodProperties("Function.prototype", functionMethods.slice(3)),
        symbolKeyed(reference("", HAS_INSTANCE_ID, false, false), "Symbol.hasInstance"),
        accessor("caller", throwTypeError, throwTypeError),
        accessor("arguments", throwTypeError, throwTypeError),
      ],
      false,
      "function-prototype",
    ),
    callable(throwTypeError, "", 0, "ThrowTypeError", ["TypeError"], [], false, "throw-type-error"),
    // A folded Object static skips lookup. Only a source program with no such fold may mutate these properties.
    {
      ...callable(
        "%Object%",
        "Object",
        1,
        "Object",
        ["OrdinaryCreateFromConstructor", "ToObject"],
        [
          ...methodProperties("Object", objectStatics.slice(0, 20)),
          reference("prototype", objectPrototype, false, false),
          ...methodProperties("Object", objectStatics.slice(20)),
        ],
        true,
        "native",
      ),
      identityOnly: ["length", "name", "prototype", ...OBJECT_STATIC_NAMES],
      fixed: HELD_OBJECT_STATICS,
      heldWith: "%Object%",
    },
    {
      ...dynamicFunctionConstructor("%Function%", "Function", functionPrototype),
      identityOnly: ["length", "name", "prototype"],
    },
    ...members("Object", objectStatics),
    ...members("Object.prototype", objectMethods).map((row) =>
      (NATIVE_OBJECT_PROTOTYPE_CONVERSIONS as readonly string[]).includes(row.callable!.initialName)
        ? { ...row, heldWith: row.id }
        : row,
    ),
    ...(
      [
        ["get", ["ToObject", "GetPrototypeOf"]],
        ["set", ["RequireObjectCoercible", "SetPrototypeOf"]],
      ] as const
    ).map(([half, needs]) => {
      const id = half === "get" ? PROTO_GETTER_ID : PROTO_SETTER_ID;
      return accessorFunction(half, id, PROTO_KEY, `Object.prototype.${PROTO_KEY}`, needs, "native", true);
    }),
    ...members("Object.prototype", legacyMethods, true),
    ...members("Function.prototype", functionMethods),
    {
      ...callable(
        HAS_INSTANCE_ID,
        "[Symbol.hasInstance]",
        1,
        "OrdinaryHasInstance",
        ["OrdinaryHasInstance"],
        [],
        false,
        "native",
      ),
      heldWith: HAS_INSTANCE_ID,
    },
    ...NATIVE_ERROR_CONSTRUCTORS.flatMap(errorRows),
    ...NATIVE_WRAPPER_CONSTRUCTORS.flatMap(wrapperRows),
    globalObjectRow,
    ...globalFunctions,
    ...arrayRows(),
    ...dateRows(),
    ...[MATH, CONSOLE, JSON_OBJECT, REFLECT].flatMap(plainObjectRows),
    ...bigintRows(),
    ...symbolRows(),
    dateToPrimitiveRow(),
    ...promiseRows(),
    ...regexpRows(),
    ...KEYED_COLLECTIONS.flatMap(collectionRows),
    ...generatorRows(),
    ...Object.entries(ITERATOR_OBJECTS).flatMap(([kind, family]) =>
      iteratorObjectRows(family, kind === "Array" ? { iterates: ["TypedArrayLength"] } : {}),
    ),
    ...Object.values(LAZY_ITERATOR_OBJECTS).flatMap((family) =>
      iteratorObjectRows(family, { names: LAZY_ITERATOR_METHODS }),
    ),
    ...proxyRows(),
    ...bufferRows(
      "ArrayBuffer",
      { length: 1, requires: ["ToIndex", "AllocateArrayBuffer"], statics: ARRAY_BUFFER_STATICS },
      [...BUFFER_SLICE, ...BUFFER_TRANSFERS, BUFFER_RESIZES.ArrayBuffer],
    ),
    ...bufferRows(
      "DataView",
      { length: 1, requires: ["RequireInternalSlot", "ToIndex", "OrdinaryCreateFromConstructor"] },
      DATA_VIEW_METHOD_ROWS,
    ),
    ...typedArrayRows(),
    ...abstractFunctionRows(AWAIT_FUNCTIONS, "Await"),
    ...asyncGeneratorRows(),
    ...abstractFunctionRows(ASYNC_GENERATOR_FUNCTIONS, "AsyncGenerator"),
    ...abstractFunctionRows(KEYED_ELEMENT_FUNCTIONS, "Promise"),
    ...asyncFunctionRows(),
    // (#8572, #8612) The global object's functions.
    ...globalFunctionRows(URI_FUNCTION_NAMES, false),
    ...globalFunctionRows(ANNEX_B_STRING_FUNCTION_NAMES, true),
    ...SPECIES_CONSTRUCTORS.map(speciesGetterRow),
    // (#8136) After every earlier row, so no earlier row moves.
    ...intlRows(),
    ...sharedBufferRows(),
    ...plainObjectRows(ATOMICS),
    ...UNLISTED_MEMBER_ROWS,
    // (#8570) After them, so no earlier row moves.
    ...weakHolderRows(),
    ...disposableStackRows("disposableStack"),
    ...BIGINT_ELEMENTS.flatMap(elementArrayRows),
    ...disposableStackRows("asyncDisposableStack"),
  ]);
  return rows.map((row) => ({
    ...row,
    aliases: [
      ...new Set([
        ...row.aliases,
        ...(row.id === "%Object%" ? ["Object"] : row.id === "%Function%" ? ["Function"] : []),
        ...rows.flatMap((parent) =>
          parent.properties.flatMap((property) => {
            const { kind, value } = property.key;
            const path =
              parent.id.slice(1, -1) + (kind === "string" ? "." + value : `[@@${value.slice("Symbol.".length)}]`);
            return property.kind === "data"
              ? property.value.kind === "intrinsic" && property.value.id === row.id
                ? [path]
                : []
              : [
                  ...(property.get === row.id ? [path + ".get"] : []),
                  ...(property.set === row.id ? [path + ".set"] : []),
                ];
          }),
        ),
      ]),
    ],
  }));
}
/**
 * Complete retained Object/Function population, including Normative Optional legacy members; (#7354 G1) the Error
 * family; (#7350 B3b-0) the wrapper families and (#7352) the Array family, whose constructors stay identity-only
 * ({@link modelledRow}).
 */
export const NATIVE_REALM_CATALOG = freeze({
  version: "ecma262-2026:Object+Function+Error+Wrappers+Array+Date:v8" as const,
  intrinsics: catalog(),
  bootstrap: [functionPrototype, throwTypeError],
  remaining: [
    "complete intrinsic descriptor population",
    "immutable Object.prototype",
    "heterogeneous prototype storage",
    "heterogeneous Get/Has/Set",
    "mixed source/builtin/bound invocation",
    "CreateDynamicFunction",
    "public ordinary-object providers",
    "public Number(value) provider",
    "other ECMAScript intrinsic families",
  ],
});

// The second Math selector requests its own properties. Keep both meanings at their original
// positions when appending selectors. The second Object selector certifies that source static calls read their method.
export const MATH_OWN_PROPERTIES_SELECTOR = originalValueIntrinsics.length;
export const NATIVE_INTRINSIC_SELECTORS: readonly string[] = Object.freeze([
  ...originalValueIntrinsics,
  MATH_ID,
  ...NATIVE_REALM_CATALOG.intrinsics.flatMap(({ id, callable }) =>
    callable &&
    (id.startsWith("%Date.prototype.") || id.startsWith("%RegExp.prototype.")) &&
    !originalValueIntrinsics.includes(id)
      ? [id]
      : [],
  ),
  ...NATIVE_REALM_CATALOG.intrinsics.flatMap(({ id, callable }) =>
    callable &&
    (id.startsWith("%Math.") || (id.startsWith("%Object.") && !id.startsWith("%Object.prototype."))) &&
    !originalValueIntrinsics.includes(id)
      ? [id]
      : [],
  ),
  "%Object%",
  ...OBJECT_ACCESSOR_METHODS.map((name) => realmMethodId("Object.prototype", name)),
  // (#8572, #8612) The global object's functions; past the second Object selector, whose place is fixed.
  ...HELD_STRING_FUNCTION_NAMES.map(intrinsicId),
  // (#8039) Appended past the second Object selector, so no earlier selector moves.
  ...proxyRows().map(({ id }) => id),
  // (#8096, #8459) Not with the ES5 Error constructors, whose selectors stay where they are.
  "%AggregateError%",
  // (#8586) Beside Promise.any's AggregateError: Promise's own selectors stand before the second Object selector.
  ...KEYED_COMBINATOR_IDS,
  ...Object.values(KEYED_ELEMENT_FUNCTIONS).map(({ id }) => id),
  "%SuppressedError%",
  // (#8565) Next to the error its disposal throws.
  ...disposableStackRows("disposableStack").map(({ id }) => id),
  // (#8108) Appended, so no earlier selector moves.
  ...SPECIES_CONSTRUCTORS.filter((name) => name !== "SharedArrayBuffer").map(speciesGetterId),
  // (#8114) Appended, so no earlier selector moves.
  ARRAY_ITERATOR_PROTOTYPE_ID,
  ARRAY_ITERATOR_NEXT_ID,
  // (#8119) Appended, so no earlier selector moves.
  ITERATOR_PROTOTYPE_ITERATOR_ID,
  // (#8121) Appended, so no earlier selector moves.
  ...ITERATOR_HELPER_IDS,
  ...ITERATOR_PROTOTYPE_ACCESSOR_IDS,
  // (#8358) With the iterator helpers: only the selectors up to the second "%Object%" keep their place.
  ITERATOR_ID,
  realmMethodId("Iterator", "from"),
  // (#8126) Appended, so no earlier selector moves.
  ...COLLECTION_ITERATOR_KINDS.flatMap((kind) => [iteratorPrototypeId(kind), iteratorNextId(kind)]),
  // (#8570) Beside the collections, whose carrier stores a weak holder.
  ...weakHolderRows().map(({ id }) => id),
  // (#8129, #8411) Appended, so no earlier selector moves.
  ...(["String", "RegExpString"] as const).flatMap((kind) => [iteratorPrototypeId(kind), iteratorNextId(kind)]),
  STRING_ITERATOR_ID,
  // (#8130, #8138) Appended, so no earlier selector moves.
  GENERATOR_FUNCTION_PROTOTYPE_ID,
  GENERATOR_FUNCTION_ID,
  // (#8333, #8386, #8368) With the generator functions: only the selectors up to the second "%Object%" keep their place.
  ...Object.values(AWAIT_FUNCTIONS).map(({ id }) => id),
  ...asyncGeneratorRows().map(({ id }) => id),
  ...Object.values(ASYNC_GENERATOR_FUNCTIONS).map(({ id }) => id),
  ...asyncFunctionRows().map(({ id }) => id),
  // (#8136) Appended, so no earlier selector moves.
  ...intlRows().map(({ id }) => id),
  ...plainObjectIds(ATOMICS),
  // (#8150) Appended, so no earlier selector moves.
  ...REGEXP_LEGACY_STATIC_IDS,
  // (#8154) Appended, so no earlier selector moves.
  realmMethodId("Date", DATE_PARSE_METHOD),
  // (#8168) Appended, so no earlier selector moves.
  realmMethodId("ArrayBuffer", ARRAY_BUFFER_IS_VIEW),
  ...sharedBufferRows().map(({ id }) => id),
  speciesGetterId("SharedArrayBuffer"),
  // (#8419, #8734) With the buffer functions: only the selectors up to the second "%Object%" keep their place.
  ...DATA_VIEW_METHODS.filter(isAppendedViewMethod).map(dataViewMethodId),
  // (#8205) Append the registry methods without moving an existing selector.
  ...SYMBOL_STATICS.map((name) => realmMethodId("Symbol", name)),
  // (#8502) Beside the other registry statics.
  ...BIGINT_STATICS.map((name) => realmMethodId("BigInt", name)),
  realmMethodId("ArrayBuffer.prototype", "slice"),
  // (#8571) Beside their family.
  ...BUFFER_TRANSFER_IDS,
  ...NAMED_BUFFER_GETTER_IDS,
  realmMethodId("ArrayBuffer.prototype", BUFFER_RESIZE_METHODS.ArrayBuffer),
  ...REGEXP_SYMBOL_METHODS.map(({ id }) => id),
  // (#8353) Appended, so no earlier selector moves.
  realmMethodId("Error", ERROR_IS_ERROR),
  // (#8221) Keep every existing selector stable.
  ...NUMBER_PREDICATES.map((key) => realmMethodId("Number", key)),
  // (#8686) Appended, so no earlier selector moves.
  ERROR_STACK_GETTER_ID,
  ERROR_STACK_SETTER_ID,
  // (#8589) Appended, so no earlier selector moves.
  HAS_INSTANCE_ID,
  // (#8589) Appended alike: the object a read of `Symbol.unscopables` names.
  ARRAY_UNSCOPABLES_ID,
  // (#8213) Appended, so no earlier selector moves.
  ...GLOBAL_FUNCTION_IDS.values(),
  // (#8361) Appended, so no earlier selector moves.
  realmMethodId("Iterator", "concat"),
  ...lazyIteratorIds("helper"),
  // (#8653) Appended alike.
  ...BIGINT_ARRAY_IDS,
  // (#8551) The second global object selector: the program reads it by a key it does not spell.
  GLOBAL_OBJECT_ID,
  // (#8415) Appended alike.
  realmMethodId("Array", "fromAsync"),
  // (#8371) Appended alike.
  ...lazyIteratorIds("wrapper"),
  // (#8927) Appended alike.
  ERROR_CAPTURE_STACK_TRACE_ID,
  // (#8847) Appended alike.
  REGEXP_ESCAPE_ID,
  // (#8898) Appended alike.
  ...disposableStackRows("asyncDisposableStack").map(({ id }) => id),
  // (#8994) Appended alike.
  SYMBOL_TO_PRIMITIVE_ID,
  // (#8903) Appended alike.
  DATE_TO_PRIMITIVE_ID,
  PROTO_GETTER_ID,
  PROTO_SETTER_ID,
]);
export const GLOBAL_NAMES_SELECTOR = NATIVE_INTRINSIC_SELECTORS.lastIndexOf(GLOBAL_OBJECT_ID);
export const MUTABLE_OBJECT_SELECTOR = NATIVE_INTRINSIC_SELECTORS.lastIndexOf("%Object%");
/** Distinct values a realm can hold, in the order of their first selector. */
export const NATIVE_VALUE_INTRINSICS: readonly string[] = Object.freeze([...new Set(NATIVE_INTRINSIC_SELECTORS)]);
export const realmIntrinsicSelector = (id: string): number => NATIVE_INTRINSIC_SELECTORS.indexOf(id);

/**
 * An identity-only row with only the own properties its `identityOnly` names and (#8108) its symbol-keyed ones, which
 * the catalog lists whole (a species constructor's `@@species`); any other row itself.
 */
function modelled(row: NativeRealmIntrinsic): NativeRealmIntrinsic {
  const { identityOnly } = row;
  return identityOnly
    ? freeze({
        ...row,
        properties: row.properties.filter(({ key }) => key.kind === "symbol" || identityOnly.includes(key.value)),
      })
    : row;
}
const MODELLED_ROWS: ReadonlyMap<string, NativeRealmIntrinsic> = new Map(
  NATIVE_REALM_CATALOG.intrinsics.map((row) => [row.id, modelled(row)]),
);
/**
 * (#7350 B3b-0) What a realm can model of the catalog row `row`: the row itself, or an identity-only constructor with
 * only the own properties its `identityOnly` names. The one gate between a constructor's complete data and what a
 * realm holds of it.
 */
export const modelledRow = (row: NativeRealmIntrinsic): NativeRealmIntrinsic => MODELLED_ROWS.get(row.id)!;
/**
 * (#8547) The catalog row `id` with every own property of its object, an ordinary object once a realm holds the value of
 * each: `undefined` where the list is not known to be complete.
 */
export const completeRow = (id: string): NativeRealmIntrinsic | undefined => COMPLETE_ROWS.get(id);
const COMPLETE_ROWS: ReadonlyMap<string, NativeRealmIntrinsic> = new Map(
  NATIVE_REALM_CATALOG.intrinsics.flatMap((row) => {
    if (!COMPLETE_ROW_IDS.has(row.id)) return [];
    const { identityOnly: _partial, initialStringKeys: _names, ...ordinary } = row;
    return [[row.id, freeze({ ...ordinary, properties: [...row.properties, ...unlistedProperties(row.id)] })] as const];
  }),
);
/** (#8547) The rows no selector reads, which a realm holds only where a complete row's properties lead to them. */
export const COMPLETE_ROW_VALUES: readonly string[] = NATIVE_REALM_CATALOG.intrinsics.flatMap(({ id }) =>
  NATIVE_VALUE_INTRINSICS.includes(id) ? [] : [id],
);
