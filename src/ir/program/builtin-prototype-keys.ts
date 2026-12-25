// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O4) The string-keyed properties the specification (ES2025, Annex B included) gives the built-in prototypes a
 * member read can reach without an own property: Object.prototype for every object and primitive, and each
 * primitive's wrapper prototype. A read of a key outside these, off a value whose prototypes no program code can
 * change, answers the object's own property or `undefined`. The realm's prototypes do not hold these properties yet,
 * so a read of one of them refuses by name; (#7354 P1) but for the Object.prototype methods the catalog marks native.
 *
 * (#7354 M1, C3) Object.prototype's keys, and (#7561) the wrapper prototypes', are the realm catalog's
 * (`OBJECT_PROTOTYPE_KEYS`, read here for every IR reader, `src/legacy/ir-bridge/selection/realm-keys.ts` re-exports them).
 */
import { PROTO_KEY } from "../../runtime/contracts/program-accessors.js";
import { PROXY_STATICS } from "../../shared/contracts/proxy.js";
import type { PrimitiveObjectConstructor } from "../../runtime/contracts/primitive-object-constructors.js";
import { INTL_ID, INTL_NAMESPACE } from "../../shared/contracts/intl-services.js";
import { mayOwnUnmodelled } from "../../runtime/contracts/realm-own-misses.js";
import { DATE_NOW_METHOD } from "../../shared/contracts/date-now.js";
import {
  HOST_ONLY_GLOBAL_NAMES,
  PROVIDED_GLOBAL_NAMES,
  STANDALONE_ABSENT_GLOBAL_NAMES,
  isProvidedGlobalName,
} from "../../shared/contracts/provided-global-name.js";
import { DATE_UTC_METHOD } from "../../shared/contracts/date-utc.js";
import { ARRAY_NAMED_HELPERS, HELPER_OBJECT_KINDS, ITERATOR_HELPERS } from "../../shared/contracts/iterator-members.js";
import { DATE_FIELD_METHODS, DATE_TIME_METHODS, DATE_TO_JSON } from "../../shared/contracts/date-components.js";
import { DATE_PARSE_METHOD } from "../../shared/contracts/date-parse.js";
import {
  DISPOSABLE_STACKS,
  DISPOSABLE_STACK_FAMILIES,
  type DisposableStackFamily,
} from "../../shared/contracts/disposable-stacks.js";
import {
  KEYED_COLLECTIONS,
  SIZED_COLLECTIONS,
  collectionSizeGetterId,
  nativeCollectionMembers,
  type KeyedCollectionName,
} from "../../shared/contracts/keyed-collections.js";
import { WEAK_HOLDERS, type WeakHolderName } from "../../shared/contracts/weak-holders.js";
import {
  BIGINT_PROTOTYPE_ID,
  BIGINT_PROTOTYPE_METHODS,
  ARRAY_BUFFER_IS_VIEW,
  ERROR_IS_ERROR,
  ERROR_CAPTURE_STACK_TRACE,
  ERROR_PREPARE_STACK_TRACE,
  ERROR_STACK,
  BUFFER_CONSTRUCTORS,
  BUFFER_CREATION,
  BUFFER_GETTER_IDS,
  BUFFER_RESIZE_METHODS,
  BUFFER_TRANSFER_METHODS,
  NAMED_BUFFER_ACCESSORS,
  ARRAY_BUFFER_PROTOTYPE_ID,
  bufferGetterId,
  SHARED_BUFFER_CONSTRUCTORS,
  SHARED_BUFFER_CREATION,
  SHARED_BUFFER_GETTER_IDS,
  SHARED_ARRAY_BUFFER_PROTOTYPE_ID,
  REGEXP_GETTER_IDS,
  SYMBOL_DESCRIPTION_GETTER_ID,
  BIGINT_ARRAY_CONSTRUCTORS,
  TYPED_ARRAY_CONSTRUCTORS,
  TYPED_ARRAY_GETTER_IDS,
  TYPED_ARRAY_METHODS,
  TYPED_ARRAY_STATICS,
  TYPED_ARRAY_PROTOTYPE_ID,
  UNHELD_TYPED_ARRAY_CONSTRUCTORS,
  realmArrayElements,
  UINT8_ARRAY_METHODS,
  UINT8_ARRAY_STATICS,
  DATA_VIEW_METHODS,
  SYMBOL_PROTOTYPE_ID,
  SYMBOL_PROTOTYPE_METHODS,
  BIGINT_STATICS,
  SYMBOL_STATICS,
  GLOBAL_FUNCTION_IDS,
  HELD_OBJECT_STATICS,
  NATIVE_ERROR_CONSTRUCTORS,
  NATIVE_OBJECT_PROTOTYPE_CONVERSIONS,
  NATIVE_OBJECT_PROTOTYPE_METHODS,
  NATIVE_REALM_CATALOG,
  OBJECT_PROTOTYPE_ID,
  REGEXP_ESCAPE_METHOD,
  REGEXP_PROTOTYPE_ID,
  REGEXP_EXEC_METHOD,
  REGEXP_TEST_METHOD,
  REGEXP_COMPILE_METHOD,
  FUNCTION_PROTOTYPE_ID,
  ASYNC_FUNCTION_ID,
  ASYNC_FUNCTION_PROTOTYPE_ID,
  ASYNC_GENERATOR_FUNCTION_ID,
  ASYNC_GENERATOR_FUNCTION_PROTOTYPE_ID,
  ASYNC_GENERATOR_PROTOTYPE_ID,
  ASYNC_ITERATOR_PROTOTYPE_ID,
  GENERATOR_FUNCTION_ID,
  GENERATOR_FUNCTION_PROTOTYPE_ID,
  GENERATOR_METHODS,
  GLOBAL_OBJECT_ID,
  ARRAY_ITERATOR_PROTOTYPE_ID,
  GENERATOR_PROTOTYPE_ID,
  ITERATOR_PROTOTYPE_ID,
  NATIVE_PROTOTYPE_METHODS,
  NATIVE_VALUE_INTRINSICS,
  NATIVE_WRAPPER_CONSTRUCTORS,
  REALM_BRAND,
  SLOPPY_FUNCTION_OWN_CALLER_KEY,
  NATIVE_STRING_PROTOTYPE_ALGORITHMS,
  type NativeStringPrototypeAlgorithm,
  UNHELD_ACCESS,
  NUMBER_DECIMAL_FORMAT_METHODS,
  NATIVE_ARRAY_PROTOTYPE_ALGORITHMS,
  ARRAY_STATICS,
  NUMBER_PREDICATES,
  WRAPPER_DATA,
  modelledRow,
  realmMethodId,
  intrinsicId,
  type BufferConstructor,
  type SharedBufferConstructor,
  type BigIntArrayConstructor,
  type TypedArrayConstructor,
  type NativeErrorConstructor,
  type NativeObjectPrototypeConversion,
  type NativeObjectPrototypeMethod,
  type NativeObjectStatic,
  type ObjectAccessorMethod,
  type NativeRealmProperty,
  type NativeWrapperConstructor,
  NATIVE_STRING_STATICS,
} from "../../runtime/contracts/native-realm-catalog.js";
import {
  ITERATOR_OBJECT_KINDS,
  ITERATOR_OBJECT_METHODS,
  LAZY_ITERATOR_KINDS,
  iteratorPrototypeId,
  lazyIteratorPrototypeId,
  type IteratorObjectKind,
} from "../../runtime/contracts/iterator-objects.js";
import { unlistedProperties } from "../../runtime/contracts/realm-unlisted-members.js";
import { REALM_STRING_FUNCTION_NAMES } from "../../shared/contracts/realm-string-functions.js";
import { NATIVE_PROMISE_METHODS, NATIVE_PROMISE_STATICS } from "../../shared/contracts/promise-members.js";

const propertiesOf = (intrinsicIds: readonly string[]): readonly NativeRealmProperty[] =>
  NATIVE_REALM_CATALOG.intrinsics.filter(({ id }) => intrinsicIds.includes(id)).flatMap(({ properties }) => properties);
const stringKeys = (properties: readonly NativeRealmProperty[]): ReadonlySet<string> =>
  new Set(properties.flatMap(({ key }) => (key.kind === "string" ? [key.value] : [])));

/** The catalog `length` of every callable the catalog marks native, by id: built once, read per member access. */
const NATIVE_LENGTHS: ReadonlyMap<string, number> = new Map(
  NATIVE_REALM_CATALOG.intrinsics.flatMap(({ id, callable }) =>
    callable?.implementation === "native" ? [[id, callable.length] as const] : [],
  ),
);
/**
 * (#7979) The built-in functions the catalog marks constructible: the realm marks every other one with its bag's
 * not-a-constructor bit (`js.object.is-constructor`).
 */
const CATALOG_CONSTRUCTORS: ReadonlySet<string> = new Set(
  NATIVE_REALM_CATALOG.intrinsics.filter(({ constructible }) => constructible).map(({ id }) => id),
);
/** Whether the catalog marks the built-in `id` constructible. */
export const isCatalogConstructor = (id: string): boolean => CATALOG_CONSTRUCTORS.has(id);
/** The catalog `length` of `parent.name` when the catalog marks it native. */
const nativeLength = (parent: string, name: string): number | undefined =>
  NATIVE_LENGTHS.get(realmMethodId(parent, name));

/**
 * (#7354 O1) `Object.<name>` with its catalog `length` when the catalog marks it native (`NATIVE_OBJECT_STATICS`): the
 * IR's one read of which statics the Prepared path lowers.
 */
export function nativeObjectStatic(
  name: string,
): { readonly name: NativeObjectStatic; readonly length: number } | undefined {
  const length = nativeLength("Object", name);
  return length === undefined ? undefined : { name: name as NativeObjectStatic, length };
}

/**
 * (#7354 P1) `name` when the catalog marks `%Object.prototype.<name>%` native: the realm's Object.prototype holds it as
 * a built-in function object (`NATIVE_OBJECT_PROTOTYPE_METHODS`).
 */
export const nativeObjectPrototypeMethod = (name: string): NativeObjectPrototypeMethod | undefined =>
  nativeLength("Object.prototype", name) === undefined || objectPrototypeConversion(name) !== undefined
    ? undefined
    : (name as NativeObjectPrototypeMethod);

/** (#7580) The catalog id of the `Object` static `name` (`%Object.defineProperty%`). */
export const objectStaticId = (name: string): string => realmMethodId("Object", name);

/** (#7580) The `Object` statics a realm holds as function values (`identityOnly` of `%Object%`). */
export { HELD_OBJECT_STATICS };

/** (#7354 P1) The catalog id of the native Object.prototype method `name`, (#7574) a conversion method's too. */
export const objectPrototypeMethodId = (name: NativeObjectPrototypeMethod | NativeObjectPrototypeConversion): string =>
  realmMethodId("Object.prototype", name);

/** (#7574) `name` when it is an Object.prototype method a realm holds with `Object` (`toString`, `valueOf`, …). */
export const objectPrototypeConversion = (name: string): NativeObjectPrototypeConversion | undefined =>
  (NATIVE_OBJECT_PROTOTYPE_CONVERSIONS as readonly string[]).includes(name)
    ? (name as NativeObjectPrototypeConversion)
    : undefined;

/** Whether `name` is a property of `Object.prototype` that a realm holds only with the Object family. */
export const heldWithObjectFamily = (name: string): boolean =>
  name === "constructor" || objectPrototypeConversion(name) !== undefined;

/** Whether a realm holds `name` of `Object.prototype`, which its global object then answers to a bare name. */
export const isObjectPrototypeName = (name: string): boolean =>
  nativeObjectPrototypeMethod(name) !== undefined || heldWithObjectFamily(name);

export { realmMethodId };
export const NATIVE_STRING_METHOD_NAMES: ReadonlySet<string> = new Set(NATIVE_STRING_PROTOTYPE_ALGORITHMS);
/** (#8624) `name` as the name of a String.prototype method the realm runs, if it is one. */
export const nativeStringMethod = (name: string | undefined): NativeStringPrototypeAlgorithm | undefined =>
  name !== undefined && NATIVE_STRING_METHOD_NAMES.has(name) ? (name as NativeStringPrototypeAlgorithm) : undefined;

/** (#7354 G1) The catalog ids of `%Error%` and of `Error.prototype.toString`. */
export const ERROR_ID = "%Error%";
export const ERROR_TO_STRING_ID = realmMethodId("Error.prototype", "toString");
/** (#8353) The catalog id of `Error.isError`. */
export const ERROR_IS_ERROR_ID = realmMethodId("Error", ERROR_IS_ERROR);
/** §23.1.3.36 Array.prototype.toString, a conversion method (`dynamic-builtin-methods.ts`). */
export const ARRAY_TO_STRING_ID = realmMethodId("Array.prototype", "toString");
/** (#8424) The catalog id of `RegExp.prototype.toString`. */
export const REGEXP_TO_STRING_ID = realmMethodId("RegExp.prototype", "toString");
/** (#8927) V8's keys of the Error constructor that a realm holds as V8 does, where the program names one of them. */
export const HELD_V8_ERROR_KEYS: ReadonlySet<string> = stringKeys(unlistedProperties(ERROR_ID));
/**
 * (#7354 G1) The keys V8 knows on the Error constructor that the specification does not: the held ones, which (#7692) a
 * computed key may reach in a realm without them, where it aborts at run time, since the realm answers the
 * specification (absent) and V8 its own; and (#9105) its hook, absent in V8 too until a program sets it. (#8827) Any
 * other object lacks them.
 */
export const V8_ERROR_KEYS: ReadonlySet<string> = new Set([...HELD_V8_ERROR_KEYS, ERROR_PREPARE_STACK_TRACE]);
/** (#7609) The catalog id of the global object. */
export {
  BIGINT_ID,
  BIGINT_STATICS,
  GLOBAL_OBJECT_ID,
  SYMBOL_ID,
  SYMBOL_STATICS,
} from "../../runtime/contracts/native-realm-catalog.js";

const WEAK_HOLDER_NAMES = WEAK_HOLDERS.map(({ name }) => name);

/** (#7350 B3a) The realm's constructor families and their names: (#7354 G1) the Error constructors, the wrappers. */
interface RealmFamilyNames {
  readonly error: NativeErrorConstructor;
  readonly wrapper: NativeWrapperConstructor;
  readonly array: "Array";
  readonly date: "Date";
  readonly regexp: "RegExp";
  readonly object: "Object";
  readonly function: "Function";
  readonly bigint: "BigInt";
  readonly collection: KeyedCollectionName;
  readonly buffer: BufferConstructor;
  readonly sharedBuffer: SharedBufferConstructor;
  readonly typedArray: TypedArrayConstructor;
  /** (#8653) The BigInt arrays, held with the TypedArrays and BigInt. */
  readonly bigintArray: BigIntArrayConstructor;
  readonly symbol: "Symbol";
  readonly proxy: "Proxy";
  readonly promise: "Promise";
  readonly weakHolder: WeakHolderName;
  readonly disposableStack: typeof DISPOSABLE_STACKS.disposableStack.name;
  readonly asyncDisposableStack: typeof DISPOSABLE_STACKS.asyncDisposableStack.name;
  readonly iterator: "Iterator";
}
/**
 * (#7709) A realm plain object, read off its catalog row: its global name and catalog id, the family a program holds it
 * with (`programObjects`), its methods (the row's properties) and, for an identity-only row (`console`), the members
 * the realm models, one of which the source must name for the program to hold it. (#8136) A row whose every initial
 * key is known (%Intl%) is held wherever it is named: a read of a key it does not model aborts at run time. Its own
 * @@toStringTag is its name.
 */
export interface RealmObject {
  readonly name: string;
  readonly id: string;
  readonly family: "math" | "console" | "json" | "reflect" | "intl" | "atomics";
  readonly methods: readonly string[];
  readonly modelled?: readonly string[];
}
const realmObject = (name: string, family: RealmObject["family"]): RealmObject => {
  const id = intrinsicId(name);
  const row = NATIVE_REALM_CATALOG.intrinsics.find((candidate) => candidate.id === id)!;
  const methods = [...stringKeys(row.properties.filter((p) => p.kind === "data" && p.value.kind === "intrinsic"))];
  const modelled = row.initialStringKeys ? undefined : row.identityOnly?.filter((key) => methods.includes(key));
  return { name, id, family, methods, modelled };
};
/** The realm's plain objects; a read of one's name is the realm's object where its family is held. */
export const REALM_OBJECT_ROWS: readonly RealmObject[] = [
  realmObject("Math", "math"),
  realmObject("console", "console"),
  realmObject("JSON", "json"),
  realmObject("Reflect", "reflect"),
  realmObject("Intl", "intl"),
  realmObject("Atomics", "atomics"),
];
/** The catalog ids of the rows that come with the intrinsic `id` (`heldWith`). */
export const rowsHeldWith = (id: string): readonly string[] =>
  NATIVE_REALM_CATALOG.intrinsics.filter(({ heldWith }) => heldWith === id).map((row) => row.id);
const REALM_OBJECTS = new Map(REALM_OBJECT_ROWS.map((row) => [row.name, row]));
/** (#8572) A global function the realm holds as a value and calls through it. */
interface HeldGlobalFunction {
  readonly name: string;
  readonly id: string;
  readonly family: "globalFunction";
}
/** The global object as its own property, which any program that has the object holds. */
interface GlobalObjectRow {
  readonly name: "globalThis";
  readonly id: string;
  readonly family?: undefined;
}
const GLOBAL_OBJECT_ROW: GlobalObjectRow = { name: "globalThis", id: GLOBAL_OBJECT_ID };
const HELD_GLOBAL_FUNCTIONS: ReadonlyMap<string, HeldGlobalFunction> = new Map(
  REALM_STRING_FUNCTION_NAMES.map((name) => [name, { name, id: intrinsicId(name), family: "globalFunction" }]),
);
/** (#8572) The catalog id of the global function `name`, if the realm holds it as a value. */
export const heldGlobalFunction = (name: string): string | undefined => HELD_GLOBAL_FUNCTIONS.get(name)?.id;
/** The realm's plain object the global `name` names, if it names one. */
export const realmObjectOf = (name: string): RealmObject | undefined => REALM_OBJECTS.get(name);
/** The catalog id of the plain object or global function `name`, if the program holds its family. */
export function heldRealmObject(families: ReadonlySet<RealmFamily>, name: string): string | undefined {
  const object = realmObjectOf(name);
  if (object) return families.has(object.family) ? object.id : undefined;
  return families.has("globalFunction") ? heldGlobalFunction(name) : undefined;
}
/**
 * (#8038) `generator`: the family of %GeneratorPrototype%, which no global names; a generator owner holds it. (#8114)
 * `arrayIterator`: %ArrayIteratorPrototype%'s, held where an array or TypedArray program names a method creating one.
 * (#8126) `collectionIterator`: %MapIteratorPrototype%'s and %SetIteratorPrototype%'s, held where a collection
 * program names one or iterates. (#8129) `stringIterator`: %StringIteratorPrototype%'s, held where a string may be
 * iterated. (#8411) `regexpStringIterator`: %RegExpStringIteratorPrototype%'s, held where a program with RegExps names
 * `matchAll`. (#8333, #8368) `asyncFunction`: Await's closures', %AsyncFunction% and its prototype, held where the program
 * has an async function. (#8586) `keyedPromise`: the keyed Promise combinators' element functions', held where a Promise
 * program names one of those.
 * (#8386) `asyncGenerator`: %AsyncGeneratorPrototype%'s, held where it has an async generator. (#8572)
 * `globalFunction`: the global functions held as values ({@link heldGlobalFunction}, `GLOBAL_FUNCTION_IDS`). (#8361) `lazyIterator`: the
 * iterators made over others, held where an iterator program names a method making one ({@link isLazyIteratorName}).
 */
export type RealmFamily =
  | keyof RealmFamilyNames
  | RealmObject["family"]
  | "generator"
  | "asyncFunction"
  | "keyedPromise"
  | "asyncGenerator"
  | "globalFunction"
  | IteratorObjectFamily
  | "lazyIterator";
/**
 * (#8157) The getters whose algorithms the realm runs natively (`NativeBuiltinFunctionDependencies.algorithms`), by
 * the family whose realm holds them: a call of one is the kernel's own call of the built-in.
 */
export const NATIVE_GETTER_IDS: readonly (readonly [RealmFamily, readonly string[]])[] = [
  ["collection", SIZED_COLLECTIONS.map(({ name }) => collectionSizeGetterId(name))],
  ["buffer", BUFFER_GETTER_IDS],
  ["sharedBuffer", SHARED_BUFFER_GETTER_IDS],
  ["typedArray", TYPED_ARRAY_GETTER_IDS],
  ["regexp", REGEXP_GETTER_IDS],
  ["symbol", [SYMBOL_DESCRIPTION_GETTER_ID]],
  ...DISPOSABLE_STACK_FAMILIES.map((family) => [family, [DISPOSABLE_STACKS[family].getter]] as const),
];
/** (#8386, #8368) The families of functions with a constructor and a [[Prototype]] of their own. */
export const FUNCTION_KINDS = [
  {
    family: "generator",
    id: GENERATOR_FUNCTION_ID,
    prototype: GENERATOR_FUNCTION_PROTOTYPE_ID,
    tag: "GeneratorFunction",
  },
  {
    family: "asyncGenerator",
    id: ASYNC_GENERATOR_FUNCTION_ID,
    prototype: ASYNC_GENERATOR_FUNCTION_PROTOTYPE_ID,
    tag: "AsyncGeneratorFunction",
  },
  { family: "asyncFunction", id: ASYNC_FUNCTION_ID, prototype: ASYNC_FUNCTION_PROTOTYPE_ID, tag: "AsyncFunction" },
] as const;
type FunctionKindFamily = (typeof FUNCTION_KINDS)[number]["family"];
/** (#8571) The getters of the buffers' prototypes a realm holds only where the program names them, by name. */
export const NAMED_BUFFER_GETTERS = (
  [
    ["buffer", "ArrayBuffer"],
    ["sharedBuffer", "SharedArrayBuffer"],
  ] as const
).flatMap(([family, owner]) =>
  NAMED_BUFFER_ACCESSORS[owner].map((name) => ({ family, name, id: bufferGetterId(owner, name) })),
);
/**
 * (#8138) The constructors of {@link FUNCTION_KINDS} a realm holds, by the families it `holds`: both the Function
 * family (their [[Prototype]], %Function%) and their own (their `prototype`). The legalization asks it of the program's
 * families, the realm requirements of the families its IR uses.
 */
export const heldFunctionConstructors = (
  holds: (family: "function" | FunctionKindFamily) => boolean,
): readonly string[] =>
  holds("function") ? FUNCTION_KINDS.filter(({ family }) => holds(family)).map(({ id }) => id) : [];
/** (#8114, #8126, #8129) The family holding the iterator objects of each kind. */
export const ITERATOR_OBJECT_FAMILIES = {
  Array: "arrayIterator",
  Map: "collectionIterator",
  Set: "collectionIterator",
  String: "stringIterator",
  RegExpString: "regexpStringIterator",
} as const satisfies Record<IteratorObjectKind, string>;
type IteratorObjectFamily = (typeof ITERATOR_OBJECT_FAMILIES)[IteratorObjectKind];
export const LAZY_ITERATOR_NAMES: ReadonlySet<string> = new Set([...HELPER_OBJECT_KINDS, "from"]);
/** (#8361) Whether `name` is that of a method making an iterator over others. */
export const isLazyIteratorName = (name: string): boolean => LAZY_ITERATOR_NAMES.has(name);
/** (#9039) Whether a program holds the iterator method `name` only where it may read an iterator's. */
export const isGatedIteratorName = (name: string): boolean => isLazyIteratorName(name) || ARRAY_NAMED_HELPERS.has(name);
/**
 * A constructor the realm serves: its global name, catalog id (`%name%`), family, and selector within the family's
 * list (`NATIVE_ERROR_CONSTRUCTORS` for `js.object.create-error`, `NATIVE_WRAPPER_CONSTRUCTORS`).
 */
interface FamilyConstructor<F extends keyof RealmFamilyNames> {
  readonly name: RealmFamilyNames[F];
  readonly id: string;
  readonly family: F;
  readonly selector: number;
}
/** (#7350 B3b-0) {@link FamilyConstructor} as a union by family, so a test of `family` narrows `name`. */
export type RealmConstructor<F extends keyof RealmFamilyNames = keyof RealmFamilyNames> =
  F extends keyof RealmFamilyNames ? FamilyConstructor<F> : never;
const constructors = <F extends keyof RealmFamilyNames>(family: F, names: readonly RealmFamilyNames[F][]) =>
  names.map((name, selector): [string, FamilyConstructor<F>] => [name, { name, id: `%${name}%`, family, selector }]);
const REALM_CONSTRUCTORS: ReadonlyMap<string, RealmConstructor> = new Map<string, RealmConstructor>([
  ...constructors("error", NATIVE_ERROR_CONSTRUCTORS),
  ...constructors("wrapper", NATIVE_WRAPPER_CONSTRUCTORS),
  ...constructors("array", ["Array"]),
  ...constructors("date", ["Date"]),
  ...constructors("regexp", ["RegExp"]),
  ...constructors("object", ["Object"]),
  ...constructors("function", ["Function"]),
  ...constructors("bigint", ["BigInt"]),
  ...constructors(
    "collection",
    KEYED_COLLECTIONS.map(({ name }) => name),
  ),
  ...constructors("buffer", BUFFER_CONSTRUCTORS),
  ...constructors("sharedBuffer", SHARED_BUFFER_CONSTRUCTORS),
  ...constructors("typedArray", TYPED_ARRAY_CONSTRUCTORS),
  ...constructors("bigintArray", BIGINT_ARRAY_CONSTRUCTORS),
  ...constructors("symbol", ["Symbol"]),
  ...constructors("proxy", ["Proxy"]),
  ...constructors("promise", ["Promise"]),
  ...constructors("weakHolder", WEAK_HOLDER_NAMES),
  ...constructors("disposableStack", [DISPOSABLE_STACKS.disposableStack.name]),
  ...constructors("asyncDisposableStack", [DISPOSABLE_STACKS.asyncDisposableStack.name]),
  ...constructors("iterator", ["Iterator"]),
]);

/**
 * (#8663) The constructors a program calls and constructs through a value, in the order the realm tests them. Not among
 * them: `Function` (dynamic code), and `Symbol` and `BigInt`, which have no [[Construct]] and are called as the
 * built-in functions they are (`heldBuiltinRungs`).
 */
export const VALUE_CONSTRUCTORS: readonly RealmConstructor[] = [...REALM_CONSTRUCTORS.values()].filter(
  ({ family }) => family !== "function" && family !== "symbol" && family !== "bigint",
);

/** (#7352) The catalog id of `Array.isArray`, a static the realm holds as a function value. */
export const IS_ARRAY_ID = realmMethodId("Array", "isArray");
/** (#7557) The catalog id of `Function.prototype`; the P1 methods' names. */
export {
  FUNCTION_PROTOTYPE_ID,
  NATIVE_OBJECT_PROTOTYPE_METHODS,
  type NativeObjectPrototypeMethod,
  type ObjectAccessorMethod,
};
export {
  ARRAY_ITERATOR_NEXT_ID,
  ARRAY_ITERATOR_PROTOTYPE_ID,
  iteratorNextId,
  lazyIteratorMethodId,
  DEFAULT_ITERATORS,
  ASYNC_GENERATOR_PROTOTYPE_ID,
  ASYNC_ITERATOR_PROTOTYPE_ITERATOR_ID,
  GENERATOR_FUNCTION_PROTOTYPE_ID,
  GENERATOR_METHODS,
  GENERATOR_PROTOTYPE_ID,
  DATE_TO_PRIMITIVE_ID,
  HAS_INSTANCE_ID,
  ITERATOR_PROTOTYPE_ID,
  ITERATOR_PROTOTYPE_ITERATOR_ID,
  SPELLED_SYMBOL_KEYED_VALUES,
  STRING_ITERATOR_ID,
  REGEXP_EXEC_ID,
  REGEXP_COMPILE_ID,
  REGEXP_COMPILE_METHOD,
  REGEXP_EXEC_METHOD,
  REGEXP_TEST_ID,
  REGEXP_TEST_METHOD,
} from "../../runtime/contracts/native-realm-catalog.js";
/** (#7557, #7560) Function.prototype's methods the realm holds by name, and one's catalog id. */
export const FUNCTION_PROTOTYPE_METHODS = NATIVE_PROTOTYPE_METHODS["Function.prototype"];
export type FunctionPrototypeMethod = (typeof FUNCTION_PROTOTYPE_METHODS)[number];
export const functionPrototypeMethodId = (name: FunctionPrototypeMethod): string =>
  realmMethodId("Function.prototype", name);
/** (#8328) String's statics the realm calls natively, and one's catalog id. */
export type NativeStringStatic = (typeof NATIVE_STRING_STATICS)[number];
export const isNativeStringStatic = (name: string): name is NativeStringStatic =>
  NATIVE_STRING_STATICS.some((held) => held === name);
export const stringStaticId = (name: NativeStringStatic): string => realmMethodId("String", name);

/**
 * (#7352) Whether a realm that holds the family of `path`'s constructor holds the static `path` (`"Array.isArray"`) as
 * a function value, so its call is the realm's method call (`dynamic-builtin-methods.ts`) and no static fold.
 */
export const realmHoldsStatic = (path: string): boolean => NATIVE_VALUE_INTRINSICS.includes(`%${path}%`);

/**
 * (#7350 B3a) `X(v)` of a wrapper constructor with NewTarget undefined (§22.1.1.1, §21.1.1.1, §20.3.1.1): ToString,
 * ToNumber or ToBoolean of the first argument, and "", +0 or false without one. The one table both routes read: the
 * front end's conversion call (`realm-static-call.ts`) and the call through the realm's value
 * (`dynamic-wrapper-constructors.ts`).
 */
export const WRAPPER_CONVERSIONS = {
  String: { to: "string", absent: "" },
  Number: { to: "number", absent: 0 },
  Boolean: { to: "boolean", absent: false },
} as const satisfies Record<
  NativeWrapperConstructor,
  { readonly to: string; readonly absent: string | number | boolean }
>;

/**
 * (#7354 G1, #7350 B3a) The realm constructor the global `name` names, if it names one: the IR's one read of which
 * global names are the realm's constructors (`realmConstructorOf` derives the IR value's answer from it).
 */
export const realmConstructorId = (name: string): RealmConstructor | undefined => REALM_CONSTRUCTORS.get(name);
export const REGEXP_ID = realmConstructorId("RegExp")!.id;

/**
 * (#8441) A realm constructor whose object a class's `super(…)` makes: not `Function`, whose source text is dynamic
 * code, nor `Proxy`, which has no `prototype` for a class to inherit.
 */
export type HeritageConstructor = RealmConstructor<Exclude<keyof RealmFamilyNames, "function" | "proxy">>;
export const isHeritageConstructor = (ctor: RealmConstructor): ctor is HeritageConstructor =>
  ctor.family !== "function" && ctor.family !== "proxy";
/** (#9028) One that code constructs with another newTarget only where the source names it: any value may be a TypedArray's. */
export type NamedConstructor = RealmConstructor<Exclude<HeritageConstructor["family"], "typedArray" | "bigintArray">>;
export const isNamedConstructor = (ctor: RealmConstructor): ctor is NamedConstructor =>
  isHeritageConstructor(ctor) && !isTypedArrayFamily(ctor.family);

const REALM_CONSTRUCTORS_BY_ID: ReadonlyMap<string, RealmConstructor> = new Map(
  [...REALM_CONSTRUCTORS.values()].map((ctor) => [ctor.id, ctor]),
);
/** (#7350 B3a) The realm constructor whose catalog id is `id`, if one is. */
export const realmConstructorById = (id: string): RealmConstructor | undefined => REALM_CONSTRUCTORS_BY_ID.get(id);

/**
 * (#7350 B3a) The refusal of a static access to `key` of the pristine realm constructor `ctor` that it, or a
 * constructor it inherits from, may own without the realm holding the property (`mayOwnUnmodelled`): the kernel
 * would abort the access at run time. The one test a constant-key member access (`dynamic-member-access.ts`) and an
 * `Object` static's target (`realm-static-call.ts`) share.
 */
export function identityOnlyKeyRefusal(ctor: RealmConstructor, key: string): string | undefined {
  return mayOwnUnmodelled(ctor.id, key)
    ? `${ctor.name}.${key} is not reachable on this path yet (#7350 B3bc)`
    : undefined;
}

/**
 * (#7350 B3a) `<name>.<key>` as a constant where the realm constructor `name` holds `key` as a data property with a
 * number value that is neither writable nor configurable (Number's value properties, §21.1.2): no program can change
 * it, so a read of it off the pristine global is that number.
 */
export function nativeConstantStatic(name: string, key: string): number | undefined {
  const ctor = realmConstructorId(name);
  const row = NATIVE_REALM_CATALOG.intrinsics.find(({ id }) => id === ctor?.id);
  const property = (row && modelledRow(row))?.properties.find(
    (own) => own.key.kind === "string" && own.key.value === key,
  );
  return property?.kind === "data" && property.value.kind === "number" && !property.writable && !property.configurable
    ? property.value.value
    : undefined;
}

/**
 * (#7354 G1) The global names the realm serves a built-in for (`Object`, `Function`, the Error constructors, (#7350
 * B3a) the wrapper constructors): the catalog's plain-name aliases, and (#7608) `globalThis`, the global object's
 * own name for itself (its catalog row, `%GlobalObject%`, has no plain alias).
 */
export const REALM_GLOBAL_NAMES: ReadonlySet<string> = new Set([
  ...NATIVE_REALM_CATALOG.intrinsics.flatMap(({ aliases }) => aliases.filter((alias) => /^[A-Za-z]+$/.test(alias))),
  "globalThis",
]);

/**
 * (#7561) The selectors of `js.object.wrapper-data`, (#7352) `js.object.has-brand`, (#7692) `js.object.unheld`, and
 * (#7574) the catalog id of the realm's root, for every IR reader.
 */
export { OBJECT_PROTOTYPE_ID, REGEXP_PROTOTYPE_ID, REALM_BRAND, UNHELD_ACCESS, WRAPPER_DATA };
/** (#7932) The buffer family's constructors, (#8365) the shared ones, and the contracts that create their objects. */
export { BUFFER_CONSTRUCTORS, BUFFER_CREATION, SHARED_BUFFER_CONSTRUCTORS, SHARED_BUFFER_CREATION };
/** (#8142) The wrapper constructors, which a value may hold (`dynamic-held-constructors.ts`). */
export { NATIVE_WRAPPER_CONSTRUCTORS };
/** (#7978) The TypedArray constructors the realm holds, and those of later editions it does not. */
export { TYPED_ARRAY_CONSTRUCTORS, UNHELD_TYPED_ARRAY_CONSTRUCTORS, type TypedArrayConstructor };
/** (#8653) The constructors of the TypedArrays whose elements are BigInts, and the element types a realm holds. */
export { BIGINT_ARRAY_CONSTRUCTORS, realmArrayElements, type BigIntArrayConstructor };
/** (#8653) Whether `family` is of TypedArray constructors, of either content type. */
export const isTypedArrayFamily = (family: RealmFamily | undefined): family is "typedArray" | "bigintArray" =>
  family === "typedArray" || family === "bigintArray";
/** (#8083) %TypedArray.prototype%, whose default `@@iterator` the realm omits. */
export { TYPED_ARRAY_PROTOTYPE_ID };
/** (#8098) %TypedArray%, whose [[Construct]] always throws. */
export { TYPED_ARRAY_ID } from "../../runtime/contracts/native-realm-catalog.js";
export {
  DATA_VIEW_ACCESSES,
  BUFFER_RESIZE_METHODS,
  BUFFER_TRANSFER_METHODS,
  DETACHED_BUFFER_MESSAGE,
  MAX_BYTE_LENGTH_KEY,
  VARYING_BUFFER_CREATION,
  type BufferTransferMethod,
  type DataViewMethod,
} from "../../runtime/contracts/native-realm-catalog.js";
/** (#8070) %TypedArray.prototype%'s methods. */
export type { TypedArrayMethod } from "../../runtime/contracts/native-realm-catalog.js";
/** (#8114, #8126) The realm's iterator objects. */
export {
  COLLECTION_DEFAULT_ITERATION,
  COLLECTION_ITERATOR_KINDS,
  ITERATION_KINDS,
  ITERATOR_OBJECTS,
  ITERATOR_OBJECT_KINDS,
  ITERATOR_OBJECT_METHODS,
  LAZY_ITERATOR_KINDS,
  LAZY_ITERATOR_METHODS,
  LAZY_ITERATOR_OBJECTS,
  collectionIteratorKind,
  iteratorPrototypeId,
  lazyIteratorPrototypeId,
  type CollectionIteratorKind,
  type IterationKind,
  type IteratorObjectKind,
} from "../../runtime/contracts/iterator-objects.js";

/**
 * (#7732, #7934) The primitive kinds whose prototype comes with their realm family rather than as a wrapper's: the kind
 * is admitted only where the program holds the family (`admittedKinds`), so the realm holds the prototype and its
 * native methods (thisBigIntValue's, thisSymbolValue's).
 */
export const FAMILY_PRIMITIVES = {
  bigint: { prototype: BIGINT_PROTOTYPE_ID, methods: BIGINT_PROTOTYPE_METHODS },
  symbol: { prototype: SYMBOL_PROTOTYPE_ID, methods: SYMBOL_PROTOTYPE_METHODS },
} as const;
export type FamilyPrimitive = keyof typeof FAMILY_PRIMITIVES;
export const isFamilyPrimitive = (kind: string): kind is FamilyPrimitive => Object.hasOwn(FAMILY_PRIMITIVES, kind);

/** The name of the prototype a primitive of `kind` reads through ("Number.prototype", "BigInt.prototype"). */
export const primitivePrototypeName = (kind: string): string =>
  `${OBJECT_OF_PRIMITIVE[kind as keyof typeof OBJECT_OF_PRIMITIVE]}.prototype`;

/**
 * The catalog id of the method `name` of a primitive kind's family prototype the realm holds with the family
 * (`toString` / `valueOf` of BigInt.prototype or Symbol.prototype), if it is one.
 */
export const primitivePrototypeMethod = (kind: string, name: string): string | undefined =>
  isFamilyPrimitive(kind) && (FAMILY_PRIMITIVES[kind].methods as readonly string[]).includes(name)
    ? realmMethodId(primitivePrototypeName(kind), name)
    : undefined;

/** (#7561) The wrapper constructor of each primitive kind: the prototype its member access reads through. */
export const WRAPPER_OF_PRIMITIVE = {
  string: "String",
  number: "Number",
  boolean: "Boolean",
} as const satisfies Readonly<Record<string, NativeWrapperConstructor>>;
/** (#8752) The constructor of the object ToObject makes of each primitive kind. */
export const OBJECT_OF_PRIMITIVE = {
  ...WRAPPER_OF_PRIMITIVE,
  symbol: "Symbol",
  bigint: "BigInt",
} as const satisfies Readonly<Record<string, PrimitiveObjectConstructor>>;

/** (#7354 P1, G1) The realm's selector of the built-in function object `id` (`js.object.intrinsic`). */
export { realmIntrinsicSelector } from "../../runtime/contracts/native-realm-catalog.js";

/** The string keys the catalog gives the named intrinsics (Annex B members included). */
export function realmStringKeys(...intrinsicIds: readonly string[]): ReadonlySet<string> {
  return stringKeys(propertiesOf(intrinsicIds));
}

/**
 * The families one of which a program must hold for an intrinsic to be in any chain: a collection's prototype,
 * (#8570) a weak holder's, (#7979) Reflect, (#8540) Atomics, (#8039) the Proxy constructor, (#8070)
 * %TypedArray.prototype%, (#8365) the shared buffers' prototype, (#8571) %ArrayBuffer.prototype%, (#8565) a
 * DisposableStack's prototype.
 */
type GatedFamily =
  | "collection"
  | "weakHolder"
  | "reflect"
  | "proxy"
  | "typedArray"
  | "intl"
  | "buffer"
  | "sharedBuffer"
  | "atomics"
  | DisposableStackFamily;
const GATED_INTRINSICS: ReadonlyMap<string, readonly GatedFamily[]> = new Map([
  ...KEYED_COLLECTIONS.map(({ name }): [string, GatedFamily[]] => [`%${name}.prototype%`, ["collection"]]),
  ...WEAK_HOLDER_NAMES.map((name): [string, GatedFamily[]] => [`%${name}.prototype%`, ["weakHolder"]]),
  ...rowsHeldWith(INTL_ID).map((id): [string, GatedFamily[]] => [id, ["intl"]]),
  [intrinsicId("Reflect"), ["reflect"]],
  [intrinsicId("Atomics"), ["atomics"]],
  [intrinsicId("Proxy"), ["proxy"]],
  [TYPED_ARRAY_PROTOTYPE_ID, ["typedArray"]],
  [ARRAY_BUFFER_PROTOTYPE_ID, ["buffer"]],
  [SHARED_ARRAY_BUFFER_PROTOTYPE_ID, ["sharedBuffer"]],
  ...DISPOSABLE_STACK_FAMILIES.map((family): [string, GatedFamily[]] => [
    intrinsicId(DISPOSABLE_STACKS[family].prototype),
    [family],
  ]),
]);
/**
 * (#8119) The intrinsics a realm holds whole wherever they are in a chain, whose keys a miss is therefore certain of:
 * %ArrayIteratorPrototype% and (#8126) the other iterator objects' prototypes (`next` is in each family's base), (#8121) %IteratorPrototype% (its accessors' functions
 * are in both iterator families' bases, and every helper a key of the program names is pinned) and
 * %GeneratorPrototype% (its methods and (#8130) its `constructor`'s %GeneratorFunction.prototype% are in its
 * family's base).
 */
const WHOLE_INTRINSICS: ReadonlySet<string> = new Set([
  ...ITERATOR_OBJECT_KINDS.map(iteratorPrototypeId),
  ...LAZY_ITERATOR_KINDS.map(lazyIteratorPrototypeId),
  ITERATOR_PROTOTYPE_ID,
  GENERATOR_PROTOTYPE_ID,
  ASYNC_ITERATOR_PROTOTYPE_ID,
  ASYNC_GENERATOR_PROTOTYPE_ID,
]);
// (#8213) A named access of a global function's key seeds it on the global object, whose key table answers for one left
// out. So the key is no reason to doubt a miss on another owner.
const catalogKeysWhere = (keep: (id: string) => boolean): ReadonlySet<string> =>
  stringKeys(
    NATIVE_REALM_CATALOG.intrinsics
      .filter(({ id }) => keep(id))
      .flatMap(({ id, properties }) =>
        id === GLOBAL_OBJECT_ID ? properties.filter((p) => !GLOBAL_FUNCTION_IDS.has(p.key.value)) : properties,
      ),
  );
const ungatedCatalogKeys = catalogKeysWhere((id) => !GATED_INTRINSICS.has(id) && !WHOLE_INTRINSICS.has(id));
const GATED_CATALOG_KEYS: readonly (readonly [readonly GatedFamily[], ReadonlySet<string>])[] = [
  ...GATED_INTRINSICS,
].map(([id, families]) => [families, catalogKeysWhere((other) => other === id)]);
/**
 * A miss for a catalogued name may come from an incompletely populated intrinsic in the chain. (#7933) A keyed
 * collection's prototype is in no chain of a program that holds no collection, and (#7979) Reflect (and %Intl% with its
 * services) in none of a program that does not name it (`holds`), so a name only those catalogue (`get`, `set`, `has`,
 * `ownKeys`, `format`, `compare`) misses there for certain.
 */
export const isRealmCatalogKey = (key: string, holds: (family: GatedFamily) => boolean): boolean =>
  ungatedCatalogKeys.has(key) || GATED_CATALOG_KEYS.some(([families, keys]) => families.some(holds) && keys.has(key));

/** The string keys `Object.prototype` owns (§20.1.3, Annex B.2.2 included). */
export const OBJECT_PROTOTYPE_KEYS = realmStringKeys("%Object.prototype%");

/**
 * (#8004) A provided global the native realm does not hold: a TypedArray constructor of a later edition
 * (`UNHELD_TYPED_ARRAY_CONSTRUCTORS`) or a host's name (`HOST_ONLY_GLOBAL_NAMES`, `STANDALONE_ABSENT_GLOBAL_NAMES`). Its global object has no such
 * property, whatever the lib declares.
 */
const isUnheldGlobalName = (name: string): boolean =>
  UNHELD_TYPED_ARRAY_CONSTRUCTORS.has(name) ||
  HOST_ONLY_GLOBAL_NAMES.has(name) ||
  STANDALONE_ABSENT_GLOBAL_NAMES.has(name);

/**
 * (#8004) Whether the realm's global environment may hold a binding of `name` before any code runs: a provided or realm
 * global it does not leave out ({@link isUnheldGlobalName}), or a key of `Object.prototype`, the global object's
 * [[Prototype]]. Any other name is a property of the global object only once code creates it.
 */
export const realmGlobalMayHold = (name: string): boolean =>
  !isUnheldGlobalName(name) &&
  (isProvidedGlobalName(name) ||
    REALM_GLOBAL_NAMES.has(name) ||
    OBJECT_PROTOTYPE_KEYS.has(name) ||
    Object.hasOwn(Object.prototype, name));

/**
 * (#8045) The provided and realm globals a standalone realm's global object has. (#8136) `Intl`, a provided global
 * before the realm held it, keeps its provided place, so the literals of a program that does not name it stay put;
 * (#8365) the shared buffers, (#8540) `Atomics`, (#8570) the weak holders and (#8961) `Iterator` alike.
 */
const PROVIDED_BEFORE_HELD: ReadonlySet<string> = new Set([
  INTL_NAMESPACE,
  ...SHARED_BUFFER_CONSTRUCTORS,
  "Atomics",
  ...WEAK_HOLDER_NAMES,
  "Iterator",
]);
export const STANDALONE_GLOBAL_NAMES: readonly string[] = [
  ...new Set([...[...REALM_GLOBAL_NAMES].filter((name) => !PROVIDED_BEFORE_HELD.has(name)), ...PROVIDED_GLOBAL_NAMES]),
].filter((name) => !isUnheldGlobalName(name));
const standaloneGlobalNames: ReadonlySet<string> = new Set(STANDALONE_GLOBAL_NAMES);

/** (#7672) Whether a standalone realm's global object has its own property `name` before any code runs. */
export const realmOwnsGlobal = (name: string): boolean => standaloneGlobalNames.has(name);

/**
 * (#8551) The built-ins a read of the global object by a computed name holds, by name. Not a plain object whose members the
 * realm holds only where the source names one (`console`), nor a function of the object's own row (`GLOBAL_FUNCTION_IDS`).
 */
export const HELD_GLOBALS: ReadonlyMap<string, RealmConstructor | RealmObject | HeldGlobalFunction | GlobalObjectRow> =
  new Map(
    [
      ...REALM_CONSTRUCTORS.values(),
      ...REALM_OBJECT_ROWS.filter(({ modelled }) => modelled === undefined),
      ...[...HELD_GLOBAL_FUNCTIONS.values()].filter(({ name }) => !GLOBAL_FUNCTION_IDS.has(name)),
      GLOBAL_OBJECT_ROW,
    ].map((row) => [row.name, row]),
  );

/**
 * (#8551) The global object's properties holding the built-ins a realm serves, by name (§19.1, §19.3, §19.4), but those
 * of its catalog row.
 */
export const GLOBAL_NAME_PROPERTIES: readonly NativeRealmProperty[] = [
  ...REALM_CONSTRUCTORS.values(),
  ...REALM_OBJECT_ROWS,
  ...HELD_GLOBAL_FUNCTIONS.values(),
  GLOBAL_OBJECT_ROW,
]
  .filter(({ name }) => !realmStringKeys(GLOBAL_OBJECT_ID).has(name))
  .map(({ name, id }) => ({
    kind: "data",
    key: { kind: "string", value: name },
    value: { kind: "intrinsic", id },
    writable: true,
    enumerable: false,
    configurable: true,
  }));

/**
 * (#7586) Whether the realm's global object holds `name` only through its [[Prototype]]: a key of `Object.prototype`
 * that no provided or realm global owns ({@link realmGlobalMayHold}'s other answers).
 */
export const inheritedGlobalKey = (name: string): boolean =>
  OBJECT_PROTOTYPE_KEYS.has(name) &&
  !isUnheldGlobalName(name) &&
  !isProvidedGlobalName(name) &&
  !REALM_GLOBAL_NAMES.has(name);

const accessorKeys = (...intrinsicIds: readonly string[]): ReadonlySet<string> =>
  stringKeys(propertiesOf(intrinsicIds).filter((property) => property.kind === "accessor"));

/** (#7354 M1, C6) The string keys `Object.prototype` holds as accessor properties (Annex B.2.2.1 `__proto__`). */
export const OBJECT_PROTOTYPE_ACCESSOR_KEYS = accessorKeys("%Object.prototype%");

/**
 * (#7354 G1, #7489) The accessor keys `Function.prototype` adds on a function's chain, `caller` and `arguments`, whose
 * getter and setter are %ThrowTypeError% (§10.2.4, AddRestrictedFunctionProperties). The realm's Function.prototype
 * holds both, and a sloppy plain function owns a `caller` (`undefined`, `js.object.init-function`).
 */
const FUNCTION_PROTOTYPE_ACCESSOR_KEYS = accessorKeys("%Function.prototype%");

export { SLOPPY_FUNCTION_OWN_CALLER_KEY };

/** The keys of the realm object `object` whose value is a member of a family (`member`), seeded with the family. */
const familyKeys = (
  object: string,
  member = (id: string) => NATIVE_REALM_CATALOG.intrinsics.some((row) => row.heldWith !== undefined && row.id === id),
): ReadonlySet<string> =>
  stringKeys(
    propertiesOf([object]).filter(
      (property) => property.kind === "data" && property.value.kind === "intrinsic" && member(property.value.id),
    ),
  );

/**
 * (#7574) The keys the realm's root holds where the program holds the Object family (`constructor`, the conversion
 * methods), seeded with the family (`familyObjects`), and (#9155) its accessor's, whose name in the source holds both.
 */
export const OBJECT_FAMILY_ROOT_KEYS: ReadonlySet<string> = new Set([
  ...familyKeys(OBJECT_PROTOTYPE_ID),
  ...OBJECT_PROTOTYPE_ACCESSOR_KEYS,
]);

/** (#7557) The catalog ids of the prototype methods a realm holds by name (`NATIVE_PROTOTYPE_METHODS`), by name. */
export const PROTOTYPE_METHOD_IDS: ReadonlyMap<string, string> = new Map(
  Object.entries(NATIVE_PROTOTYPE_METHODS).flatMap(([parent, names]) =>
    names.map((name): [string, string] => [name, realmMethodId(parent, name)]),
  ),
);
export const PROTOTYPE_METHOD_NAMES: ReadonlySet<string> = new Set(PROTOTYPE_METHOD_IDS.keys());
type DateTimeValueMethod = Exclude<(typeof DATE_TIME_METHODS)[number], "valueOf">;
/**
 * (#7557) The member names of the built-in functions a call through a value may answer, by the group of
 * `heldBuiltinRungs` that names its rungs from it, and (#7709) the realm plain objects' methods
 * ({@link REALM_OBJECT_ROWS}): the source walk's `methodValues` reads the same names ({@link VALUE_BUILTIN_NAMES}), so
 * a rung and the walk cannot differ.
 */
export const BUILTIN_RUNG_NAMES = Object.freeze({
  call: NATIVE_PROTOTYPE_METHODS["Function.prototype"],
  methods: NATIVE_OBJECT_PROTOTYPE_METHODS,
  // (#8903) A descriptor's `get` and `set` are read as values, or run by a member access.
  proto: PROTO_KEY,
  string: NATIVE_STRING_PROTOTYPE_ALGORITHMS,
  number: NUMBER_DECIMAL_FORMAT_METHODS,
  conversions: ["toString", "valueOf"],
  localeString: "toLocaleString",
  // (#8297) `valueOf` is answered with `toString` by the conversion methods (`conversionMethods`), which
  // OrdinaryToPrimitive and a call share: a rung here would be a second answer.
  dateTime: DATE_TIME_METHODS.filter((name): name is DateTimeValueMethod => name !== "valueOf"),
  dataView: DATA_VIEW_METHODS,
  arrayBufferIsView: ARRAY_BUFFER_IS_VIEW,
  errorIsError: ERROR_IS_ERROR,
  typedArray: TYPED_ARRAY_METHODS,
  typedArrayStatics: TYPED_ARRAY_STATICS,
  uint8Array: UINT8_ARRAY_METHODS,
  uint8ArrayStatics: UINT8_ARRAY_STATICS,
  bigint: "BigInt",
  symbol: "Symbol",
  dateNow: DATE_NOW_METHOD,
  dateUTC: DATE_UTC_METHOD,
  numberPredicates: NUMBER_PREDICATES,
  arrayStatics: ARRAY_STATICS,
  array: NATIVE_ARRAY_PROTOTYPE_ALGORITHMS,
  statics: HELD_OBJECT_STATICS,
} as const);
const UNGATED_VALUE_NAMES: ReadonlySet<string> = new Set(Object.values(BUILTIN_RUNG_NAMES).flat());
/** (#7933) The names of the keyed collections' native methods and (#9201) statics. */
export const COLLECTION_MEMBER_NAMES: ReadonlySet<string> = new Set(
  KEYED_COLLECTIONS.flatMap((collection) =>
    [...nativeCollectionMembers(collection), ...collection.statics].map(([name]) => name),
  ),
);
const ITERATOR_HELPER_NAMES = ITERATOR_HELPERS.map(([name]) => name);
/**
 * (#8038, #8071) The prototype methods of a family whose objects only the realm's own algorithms make, by family;
 * (#8358) with the iterator helpers every iterator inherits, (#8091) with the Promise statics, whose names (`all`,
 * `resolve`) are as common; (#8154) Date.prototype's field methods and (#9258) `Date.parse`, which is JSON's name too;
 * (#8423) RegExp.prototype's; (#8254) Proxy.revocable; (#8571) the buffers' prototypes' members held by name, the getters too, which a descriptor's `get` reads as values.
 */
const FAMILY_PROTOTYPE_METHODS: readonly (readonly [RealmFamily, readonly string[]])[] = [
  ["generator", [...GENERATOR_METHODS, ...ITERATOR_HELPER_NAMES]],
  ["asyncGenerator", GENERATOR_METHODS],
  ...[...new Set(Object.values(ITERATOR_OBJECT_FAMILIES))].map(
    (family) => [family, [...ITERATOR_OBJECT_METHODS, ...ITERATOR_HELPER_NAMES]] as const,
  ),
  ["promise", [...NATIVE_PROMISE_METHODS, ...NATIVE_PROMISE_STATICS]],
  ["weakHolder", WEAK_HOLDERS.flatMap(({ methods }) => methods.map(([name]) => name))],
  ["symbol", SYMBOL_STATICS],
  ["bigint", BIGINT_STATICS],
  ["date", [...DATE_FIELD_METHODS, DATE_TO_JSON, DATE_PARSE_METHOD]],
  ["regexp", [REGEXP_EXEC_METHOD, REGEXP_TEST_METHOD, REGEXP_COMPILE_METHOD, REGEXP_ESCAPE_METHOD]],
  ["proxy", PROXY_STATICS.map(([name]) => name)],
  ["globalFunction", REALM_STRING_FUNCTION_NAMES],
  ["buffer", [...BUFFER_TRANSFER_METHODS, BUFFER_RESIZE_METHODS.ArrayBuffer, ...NAMED_BUFFER_ACCESSORS.ArrayBuffer]],
  ["sharedBuffer", [BUFFER_RESIZE_METHODS.SharedArrayBuffer, ...NAMED_BUFFER_ACCESSORS.SharedArrayBuffer]],
  ...DISPOSABLE_STACK_FAMILIES.map((family) => [family, DISPOSABLE_STACKS[family].methods] as const),
  ["iterator", ITERATOR_HELPER_NAMES],
];
/** (#8686, #8927, #9105) The names whose functions the realm runs for an error's `stack`. */
export const ERROR_FUNCTION_NAMES: ReadonlySet<string> = new Set([
  ERROR_STACK,
  ERROR_CAPTURE_STACK_TRACE,
  ERROR_PREPARE_STACK_TRACE,
]);
/**
 * The families one of which a program must hold for a value read under `name` to be a built-in: a realm plain
 * object's method (`log` is the console's, and would be Math's too) is held only with its object, (#7933) a keyed
 * collection's only with a collection. None for a name some rung group of {@link BUILTIN_RUNG_NAMES} holds in any
 * program (`forEach` is Array.prototype's too).
 */
export const familiesOfMethodValue = (name: string): readonly RealmFamily[] =>
  UNGATED_VALUE_NAMES.has(name)
    ? []
    : [
        ...REALM_OBJECT_ROWS.filter((row) => row.methods.includes(name)).map((row) => row.family),
        ...(COLLECTION_MEMBER_NAMES.has(name) ? (["collection"] as const) : []),
        ...FAMILY_PROTOTYPE_METHODS.filter(([, methods]) => methods.includes(name)).map(([family]) => family),
        ...(ERROR_FUNCTION_NAMES.has(name) ? (["error"] as const) : []),
      ];
export const VALUE_BUILTIN_NAMES: ReadonlySet<string> = new Set([
  ...UNGATED_VALUE_NAMES,
  ...REALM_OBJECT_ROWS.flatMap((object) => object.methods),
  ...COLLECTION_MEMBER_NAMES,
  ...FAMILY_PROTOTYPE_METHODS.flatMap(([, methods]) => methods),
]);

/** (#7557) The catalog id of a wrapper prototype's method `name` (`%Number.prototype.valueOf%`). */
export const wrapperMethodId = (wrapper: NativeWrapperConstructor, name: string): string =>
  realmMethodId(`${wrapper}.prototype`, name);

/** (#7557) Function.prototype's methods the realm holds where a key names one. */
const FUNCTION_PROTOTYPE_METHOD_KEYS: ReadonlySet<string> = new Set(FUNCTION_PROTOTYPE_METHODS);
/** (#7557) Function.prototype's keys the realm holds where the program holds the Function family (`constructor`). */
const FUNCTION_FAMILY_KEYS = familyKeys(FUNCTION_PROTOTYPE_ID, (id) => realmConstructorById(id)?.family === "function");

/**
 * (#7557) Whether the realm's Function.prototype holds `key`, so a function's read of it is the realm's [[Get]]: its
 * methods held by name, and its family keys where the program holds the Function family (`family`).
 */
export const functionPrototypeHolds = (key: string, family: boolean): boolean =>
  FUNCTION_PROTOTYPE_METHOD_KEYS.has(key) || (family && FUNCTION_FAMILY_KEYS.has(key));

const functionPrototypeKeys = realmStringKeys(FUNCTION_PROTOTYPE_ID);

/**
 * (#7557) Function.prototype's keys the realm may lack (`caller`, …; `constructor`, which only a program that holds
 * the Function family has): an own-property query of it with one of them is unknown, never absent.
 */
export const FUNCTION_PROTOTYPE_UNHELD_KEYS: ReadonlySet<string> = new Set(
  [...functionPrototypeKeys].filter((key) => key !== "length" && key !== "name" && !functionPrototypeHolds(key, false)),
);

/** Keys a function can inherit from a held Object.prototype without an intervening Function.prototype descriptor. */
export const FUNCTION_INHERITED_ROOT_KEYS: ReadonlySet<string> = new Set(
  [...OBJECT_FAMILY_ROOT_KEYS].filter((key) => !functionPrototypeKeys.has(key)),
);

/** (#7354 P1) Object.prototype's keys the realm's Object.prototype does not hold. */
const UNPOPULATED_OBJECT_PROTOTYPE_KEYS = new Set(
  [...OBJECT_PROTOTYPE_KEYS].filter((key) => nativeObjectPrototypeMethod(key) === undefined),
);

/**
 * (#7574) Object.prototype's keys the realm's root lacks even where the program holds the Object family (the Annex B
 * helpers): an own-property query of the root with one of them is unknown, never absent.
 */
export const OBJECT_PROTOTYPE_UNHELD_KEYS: ReadonlySet<string> = new Set(
  [...UNPOPULATED_OBJECT_PROTOTYPE_KEYS].filter((key) => !OBJECT_FAMILY_ROOT_KEYS.has(key)),
);

/**
 * (#7354 F1b) The keys a read of a source function reaches on Function.prototype and Object.prototype that the realm
 * does not hold: every key the catalog gives them but `length` and `name`, which every function value owns from its
 * creation, and (#7489) Function.prototype's accessors, which the realm holds.
 */
const FUNCTION_REACHABLE_KEYS = new Set(
  [...functionPrototypeKeys, ...UNPOPULATED_OBJECT_PROTOTYPE_KEYS].filter(
    (key) => key !== "length" && key !== "name" && !FUNCTION_PROTOTYPE_ACCESSOR_KEYS.has(key),
  ),
);

/**
 * The keys a read of each value reaches through built-in prototypes (or, for a string, its own exotic keys) that the
 * realm does not hold. (#7354 P1) The methods it holds on Object.prototype are not among them: the realm's [[Get]]
 * finds them on an object's chain, and every other kind's prototypes lack them.
 */
export const BUILTIN_REACHABLE_KEYS = {
  object: UNPOPULATED_OBJECT_PROTOTYPE_KEYS,
  function: FUNCTION_REACHABLE_KEYS,
  number: new Set([...UNPOPULATED_OBJECT_PROTOTYPE_KEYS, ...realmStringKeys("%Number.prototype%")]),
  boolean: new Set([...UNPOPULATED_OBJECT_PROTOTYPE_KEYS, ...realmStringKeys("%Boolean.prototype%")]),
  string: new Set([...UNPOPULATED_OBJECT_PROTOTYPE_KEYS, ...realmStringKeys("%String.prototype%")]),
  bigint: new Set([...UNPOPULATED_OBJECT_PROTOTYPE_KEYS, ...realmStringKeys(BIGINT_PROTOTYPE_ID)]),
  symbol: new Set([...UNPOPULATED_OBJECT_PROTOTYPE_KEYS, ...realmStringKeys(SYMBOL_PROTOTYPE_ID)]),
} as const satisfies Readonly<Record<string, ReadonlySet<string>>>;

/** A canonical array index (§6.1.7): a string's own indexed character. */
export function isArrayIndexKey(key: string): boolean {
  return /^(0|[1-9][0-9]*)$/.test(key) && Number(key) < 2 ** 32 - 1;
}
