// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LazyIteratorKind, LazyIteratorMethod } from "../../runtime/contracts/iterator-objects.js";
import { SPECIES_CONSTRUCTORS, speciesGetterId } from "../../shared/contracts/realm-species.js";
import { builtinOfCandidate } from "../../shared/contracts/method-candidates.js";
import { DATE_NOW_ID } from "../../shared/contracts/date-now.js";
import { DATE_UTC_ID } from "../../shared/contracts/date-utc.js";
import { throwTypeError } from "../../runtime/contracts/realm-catalog-rows.js";
import { DISPOSABLE_STACKS, DISPOSABLE_STACK_FAMILIES } from "../../shared/contracts/disposable-stacks.js";
import { KEYED_COLLECTIONS, MAP_GROUP_BY, nativeCollectionMembers } from "../../shared/contracts/keyed-collections.js";
import {
  ITERATOR_GETTER_IDS,
  ITERATOR_PROTOTYPE_ACCESSORS,
  iteratorAccessorId,
} from "../../shared/contracts/iterator-members.js";
import { WEAK_HOLDERS } from "../../shared/contracts/weak-holders.js";
import { abstractConstructorRungs } from "./dynamic-abstract-constructors.js";
import { collectionMethod, mapGroupBy } from "./dynamic-collections.js";
import { weakHolderMethod } from "./dynamic-weak-holders.js";
import { generatorMethod } from "./dynamic-generators.js";
import { arrayIteratorMethod } from "./dynamic-array-iterators.js";
import { heldIteratorNexts } from "./dynamic-iterator-protocol.js";
import { iteratorConcat } from "./dynamic-iterator-concat.js";
import { HELPER_METHODS } from "./dynamic-lazy-iterators.js";
import { WRAPPER_METHODS, iteratorFrom } from "./dynamic-iterator-from.js";
import { iteratorHelper, type Helper } from "./dynamic-iterator-helper-calls.js";
import { helperKinds, reachesIteratorMethod } from "./dynamic-iterator-helper-object.js";
import { ARRAY_NAMED_HELPERS } from "../../shared/contracts/iterator-members.js";
import { EAGER_HELPERS } from "./dynamic-iterator-helpers.js";
import { LAZY_HELPERS } from "./dynamic-lazy-helpers.js";
import { functionToString } from "./dynamic-function-methods.js";
import { sharedNamedCall, type NamedAccess } from "./dynamic-shared-named-access.js";
import { stringIteratorMethod } from "./dynamic-string-iterators.js";
import { REVOKER_ID } from "../../shared/contracts/proxy.js";
import { revocable, revokeProxy } from "./dynamic-proxy-revocable.js";
import { AWAIT_ALGORITHMS } from "./dynamic-async-functions.js";
import { ASYNC_GENERATOR_ALGORITHMS, asyncGeneratorMethod } from "./dynamic-async-generators.js";
import { PROMISE_ALGORITHMS } from "./dynamic-promise.js";
import { KEYED_ELEMENT_ALGORITHMS } from "./dynamic-promise-statics.js";
import { bufferSlice, immutableSlice } from "./dynamic-buffer-slice.js";
import { bufferResize, bufferTransfer, dataViewMethod, type ByteBuffer } from "./dynamic-buffer.js";
import { typedArrayMethod } from "./dynamic-typed-array-methods.js";
import { typedArrayFrom, typedArrayOf } from "./dynamic-typed-array-from.js";
import { UINT8_ARRAY_METHOD_ALGORITHMS, UINT8_ARRAY_STATIC_ALGORITHMS } from "./dynamic-uint8-array-text.js";
import { dateFieldMethod, dateNow, dateParse, dateTimeMethod, dateUTC } from "./dynamic-date.js";
import { dateToJson } from "./date-to-json.js";
import { DATE_FIELD_METHODS, DATE_TO_JSON } from "../../shared/contracts/date-components.js";
import { DATE_PARSE_METHOD } from "../../shared/contracts/date-parse.js";
/**
 * (#7354 P1, G1) The dynamic-value legalization of a call whose callee may be a built-in the realm holds, answered by
 * the callee's identity with the realm's function object: the Object.prototype methods held by name, the conversion
 * methods of `conversionMethods` (`Error.prototype.toString`, (#7561) a wrapper's `valueOf` / `toString`, (#7574)
 * Object.prototype's), (#7352) `Array.isArray`, (#7580) the `Object` statics the program reads as values and (#7557)
 * `Function.prototype` itself. Each answers the built-in's own algorithm (`builtin-method-algorithms.ts`), because its
 * steps (ToPropertyKey, ToString) can call the program's code, which only the program can run (`stringOf`).
 *
 * (#7557) {@link heldBuiltinRungs} is the one list of those tests over a {@link BuiltinCall}. A method call `o.m(v)`
 * tests the rungs named `m` at its site, as it did before a built-in could be called through a value: the callee it
 * read under `m` is the pristine member in every program that holds no built-in as a value. A call through a value
 * can be a built-in only where the source reads that built-in's name as a value ({@link heldAsValue}): a detached call
 * (`var d = Object.defineProperty; d(o, k, v)`) tests the rungs that read no `this` at its site, (#10031) one whose
 * spelling tells the method's name calls the shared function that tests that name's rungs, and any other callee is the dispatcher's built-in arm, which calls the realm's built-in caller, the one body that tests every such rung
 * (`dynamic-builtin-call.ts`). A built-in without a rung, or a program without a dispatcher, is the run-time abort.
 */
import { globalNumberPredicate, numberPredicate } from "./dynamic-number-predicates.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { closureMethodArity, irClosureMethodReference } from "../core/closure-invocation-callables.js";
import {
  COLLECTION_DEFAULT_ITERATION,
  ITERATOR_PROTOTYPE_ITERATOR_ID,
  LAZY_ITERATOR_METHODS,
  lazyIteratorMethodId,
  HAS_INSTANCE_ID,
  DATE_TO_PRIMITIVE_ID,
  SYMBOL_TO_PRIMITIVE_ID,
  ITERATOR_DISPOSE_ID,
  ASYNC_ITERATOR_DISPOSE_ID,
  STRING_ITERATOR_ID,
  BIGINT_ID,
  BIGINT_STATICS,
  DATA_VIEW_ACCESSES,
  SYMBOL_ID,
  SYMBOL_STATICS,
  ERROR_IS_ERROR_ID,
  FUNCTION_PROTOTYPE_ID,
  BUILTIN_RUNG_NAMES,
  realmConstructorId,
  BUFFER_RESIZE_METHODS,
  BUFFER_TRANSFER_MODE,
  NAMED_BUFFER_GETTERS,
  NATIVE_GETTER_IDS,
  ASYNC_ITERATOR_PROTOTYPE_ITERATOR_ID,
  GENERATOR_METHODS,
  REGEXP_EXEC_ID,
  REGEXP_COMPILE_ID,
  REGEXP_COMPILE_METHOD,
  REGEXP_EXEC_METHOD,
  REGEXP_TEST_ID,
  REGEXP_TEST_METHOD,
  nativeObjectStatic,
  objectPrototypeMethodId,
  objectStaticId,
  realmMethodId,
  REALM_OBJECT_ROWS,
  wrapperMethodId,
  type NativeObjectPrototypeMethod,
  heldGlobalFunction,
  type BufferTransferMethod,
} from "./builtin-prototype-keys.js";
import {
  functionHasInstance,
  isRawJson,
  isError,
  isView,
  heldStringFunction,
  mathFixed,
  mathRandom,
  mathExtrema,
  mathSumPrecise,
  ownProperty,
  prototypeOf,
  type BuiltinCall,
  type Call,
} from "./builtin-method-algorithms.js";
import { jsonParse } from "./dynamic-json-parse.js";
import { stringMethod } from "./string-method-algorithms.js";
import { charCodeSiteTests } from "./dynamic-string-statics.js";
import {
  builtinMethodChain,
  conversionMethods,
  functionMethodTest,
  identityRung,
  localeStringRungs,
  numberMethodRung,
  type Algorithm,
  type BuiltinMethodTest,
} from "./dynamic-builtin-methods.js";
import { bigintAsWidth } from "./dynamic-bigint-width.js";
import { bigintOf } from "./dynamic-bigint.js";
import {
  heldSpelledValues,
  spelledValuesRead,
  symbolFor,
  symbolKeyFor,
  symbolOf,
  symbolToPrimitive,
} from "./dynamic-symbol.js";
import { consoleMethod } from "./dynamic-console.js";
import { mathHypot } from "./dynamic-math-hypot.js";
import { ATOMICS_ALGORITHMS } from "./dynamic-atomics.js";
import { REFLECT_ALGORITHMS } from "./dynamic-reflect.js";
import { CONSOLE_METHODS } from "../../shared/contracts/console-output.js";
import { mathExtremaOf } from "../../shared/contracts/math-extrema.js";
import {
  MATH_HYPOT,
  MATH_RANDOM,
  MATH_SUM_PRECISE,
  NUMERIC_MATH_METHODS,
  REALM_MATH_ALGORITHMS,
  type RealmMathAlgorithm,
} from "../../shared/contracts/math-methods.js";
import { constantKeyOf } from "./dynamic-member-access.js";
import { sourceEntryCandidate } from "./function-value-projection.js";
import { isArray } from "./dynamic-array-species.js";
import { callWithList, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";
import {
  canMakeWrapper,
  holdsFamily,
  madeObjectKinds,
  reachesSymbol,
  holdsIteratorPrototype,
  reachesIteratorPrototype,
  reachesIteratorSetters,
  namesUnheldSymbol,
  readsSymbolKey,
  type LegalizationProgram,
  type ProgramObjects,
} from "./dynamic-value-kinds.js";
import { objectStaticTest, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { radixArgument } from "./number-to-string-radix.js";
import { arrayCallback } from "./dynamic-array-callback.js";
import { arrayLikeElements } from "./dynamic-array-like.js";
import { arrayReduce } from "./dynamic-array-reduce.js";
import { DOWN, UP } from "./dynamic-index-loop.js";
import { arraySlice } from "./dynamic-array-slice.js";
import { arrayFrom, arrayOf } from "./dynamic-array-from.js";
import { arrayFromAsync } from "./dynamic-array-from-async.js";
import { arrayIncludes, arrayIndexOf, arrayLastIndexOf } from "./dynamic-array-index-of.js";
import { arrayJoin, arrayToLocaleString } from "./dynamic-array-join.js";
import { jsonStringify } from "./dynamic-json-format.js";
import { rawJson } from "./dynamic-raw-json.js";
import { arrayConcat } from "./dynamic-array-concat.js";
import { arrayToReversed, arrayToSpliced, arrayWith } from "./dynamic-array-copies.js";
import { regexpSymbolSplit } from "./dynamic-regexp-split.js";
import { regexpSymbolMatchAll } from "./regexp-match-all.js";
import { arrayCopyWithin, arrayFill } from "./dynamic-array-fill.js";
import { regexpSymbolReplace } from "./regexp-symbol-replace.js";
import { PROTO_GETTER_ID, PROTO_KEY, PROTO_SETTER_ID } from "../../runtime/contracts/program-accessors.js";
import { REGEXP_LEGACY_NAMES } from "../../runtime/contracts/realm-regexp-legacy.js";
import { REGEXP_SYMBOL_METHODS, type RegExpSymbolMethod } from "../../runtime/contracts/regexp-symbol-methods.js";
import { regexpCompile } from "./regexp-compile.js";
import { regexpInputRungs, spelledLegacyGetters } from "./regexp-legacy-statics.js";
import { asyncIteratorDispose, iteratorDispose } from "./iterator-disposers.js";
import { dateToPrimitive } from "./date-to-primitive.js";
import { regexpExec, regexpSymbolMatchOrSearch, regexpTest } from "./dynamic-regexp-test.js";
import { arrayAt } from "./dynamic-array-at.js";
import { arrayPop } from "./dynamic-array-pop.js";
import { arrayPush } from "./dynamic-array-push.js";
import { arrayReverse } from "./dynamic-array-reverse.js";
import { arrayShift, arrayUnshift } from "./dynamic-array-shift.js";
import { arrayFlat, arrayFlatMap } from "./dynamic-array-flat.js";
import { arraySplice } from "./dynamic-array-splice.js";
import { arraySort, arrayToSorted } from "./dynamic-array-sort.js";
import { disposableStackMethod } from "./dynamic-disposable-stacks.js";
import { heldConstructorRungs } from "./dynamic-held-constructors.js";
import { realmCodeRungs } from "./dynamic-realm-code.js";
import { iteratorSetter } from "./dynamic-iterator-setters.js";
import { OBJECT_ACCESSOR_ALGORITHMS } from "./dynamic-legacy-accessors.js";
import { protoGetter, protoSetter } from "./dynamic-proto-accessor.js";
import { captureStackTrace, errorStackGetter, errorStackSetter } from "./dynamic-error-stack.js";
import {
  ERROR_CAPTURE_STACK_TRACE,
  ERROR_CAPTURE_STACK_TRACE_ID,
  ERROR_STACK,
  ERROR_STACK_GETTER_ID,
  ERROR_STACK_SETTER_ID,
} from "../../runtime/contracts/realm-error-family.js";
import { REALM_STRING_FUNCTION_NAMES } from "../../shared/contracts/realm-string-functions.js";
import {
  GLOBAL_FUNCTION_IDS,
  GLOBAL_NUMBER_PREDICATES,
  MAP_GROUP_BY_ID,
  REGEXP_ESCAPE_ID,
  REGEXP_ESCAPE_METHOD,
  regexpGetterId,
} from "../../runtime/contracts/native-realm-catalog.js";
import { flagsThroughProxy } from "./proxy-regexp-flags.js";
import { regexpEscape } from "./regexp-escape.js";

/**
 * A built-in a callee may be: the catalog ids of its function objects and its identity test at a call. `name`: the
 * member a call `x.name(…)` reads it under (`hasOwnProperty`, `toString`, …); `Function.prototype` is no member's
 * method and has none. `thisless`: it reads no `this`, so in a program without a built-in caller a detached call may
 * be it at the call's own site.
 */
export interface BuiltinRung {
  readonly name?: string;
  readonly thisless?: boolean;
  /** (#8071) The realm itself calls it through a value (a job calls a thenable's `then`), whatever the source reads. */
  readonly realmCalls?: boolean;
  /** (#8624) No receiver but a string or a String object finds it under its name. */
  readonly ofString?: true;
  /** (#8142) It has a [[Construct]], which `new` through a value answers (`dynamic-held-constructors.ts`). */
  readonly constructible?: true;
  readonly ids: readonly string[];
  /** (#8455) The key of its shared function where `ids` varies with the program; else its one id. */
  readonly key?: string;
  readonly test: (b: ObjectStaticBuilders, call: BuiltinCall) => BuiltinMethodTest;
}
/**
 * (#8402) The algorithm of a Math member the realm calls natively (`REALM_MATH_ALGORITHMS`): the variadic extrema, the
 * generator, or a fixed-arity method over its parameters.
 */
const mathAlgorithm = (name: RealmMathAlgorithm): Algorithm => {
  if (name === MATH_RANDOM) return mathRandom;
  const extrema = mathExtremaOf(NUMERIC_MATH_METHODS[name].intrinsic);
  return extrema === undefined
    ? (b, call, r) => mathFixed(b, call, name, r)
    : (b, call, r) => mathExtrema(b, call, extrema, r);
};
/**
 * The algorithm of each realm plain object method a call answers, by catalog id: the Math members the realm calls
 * natively, (#9126) `Math.hypot`, (#8359) `Math.sumPrecise`, (#7771) `JSON.parse` and (#8360) the raw JSON functions
 * (`JSON.stringify` has a rung of its own), (#7709) the console's output methods, (#7979) the native Reflect functions
 * and (#8540) the Atomics functions. A method without one has no rung: a call of it is the run-time abort.
 */
const REALM_OBJECT_ALGORITHMS: ReadonlyMap<string, Algorithm> = new Map([
  ...REALM_MATH_ALGORITHMS.map((name): [string, Algorithm] => [realmMethodId("Math", name), mathAlgorithm(name)]),
  [realmMethodId("Math", MATH_HYPOT), mathHypot],
  [realmMethodId("Math", MATH_SUM_PRECISE), mathSumPrecise],
  [realmMethodId("JSON", "parse"), jsonParse],
  [realmMethodId("JSON", "rawJSON"), rawJson],
  [realmMethodId("JSON", "isRawJSON"), isRawJson],
  ...CONSOLE_METHODS.map((name): [string, Algorithm] => [realmMethodId("console", name), consoleMethod(name)]),
  ...Object.entries({ Reflect: REFLECT_ALGORITHMS, Atomics: ATOMICS_ALGORITHMS }).flatMap(([owner, algorithms]) =>
    Object.entries(algorithms).map(([name, algorithm]): [string, Algorithm] => [realmMethodId(owner, name), algorithm]),
  ),
]);

/** (#8358) The rung of the %IteratorPrototype% helper `name`, answered at the sites `named` tells. */
const iteratorHelperRung = (name: string, helper: Helper, named: Pick<BuiltinRung, "name">): BuiltinRung =>
  identityRung(
    realmMethodId("IteratorPrototype", name),
    (b, call, r) => iteratorHelper(b, name, helper, call, r),
    named,
  );

/**
 * (#8361, #8371) The rungs of the methods making an iterator over others that the source may reach, and of the methods of
 * what they make. They have no name, so only the realm's caller holds their bodies: `concat`, `map` and `from` are most
 * often an Array's, whose sites would each hold one.
 */
function lazyIteratorRungs(objects: ProgramObjects): BuiltinRung[] {
  const [kinds, wraps] = [helperKinds(objects), reachesIteratorMethod(objects, "from")];
  const methodsOf = (kind: LazyIteratorKind, algorithms: Readonly<Record<LazyIteratorMethod, Algorithm>>) =>
    LAZY_ITERATOR_METHODS.map((name) => identityRung(lazyIteratorMethodId(kind, name), algorithms[name], {}));
  return [
    ...kinds.map((kind) =>
      kind === "concat"
        ? identityRung(realmMethodId("Iterator", kind), iteratorConcat, {})
        : iteratorHelperRung(kind, LAZY_HELPERS[kind], {}),
    ),
    ...(kinds.length > 0 ? methodsOf("helper", HELPER_METHODS) : []),
    ...(wraps ? [identityRung(realmMethodId("Iterator", "from"), iteratorFrom, {})] : []),
    ...(wraps ? methodsOf("wrapper", WRAPPER_METHODS) : []),
  ];
}

/** RegExp.prototype's methods under a well-known symbol, by the symbol. */
const REGEXP_SYMBOL_ALGORITHMS: Readonly<Record<RegExpSymbolMethod["name"], Algorithm>> = {
  split: regexpSymbolSplit,
  match: regexpSymbolMatchOrSearch("match"),
  search: regexpSymbolMatchOrSearch("search"),
  replace: regexpSymbolReplace,
  matchAll: regexpSymbolMatchAll,
};
/**
 * Whether a value of the program may be `rung`'s built-in: the source reads its name as a value
 * (`ProgramObjects.methodValues`), the only read that reaches it other than the call `x.name(…)`, or (#8071) the realm
 * calls it itself.
 */
export const heldAsValue = (program: LegalizationProgram, rung: Pick<BuiltinRung, "name" | "realmCalls">): boolean =>
  rung.name === undefined || rung.realmCalls === true || program.objects.methodValues.has(rung.name);

export function uncoerced(value: IrValueId, definitions: ReadonlyMap<IrValueId, IrInstr>): IrValueId {
  const definition = definitions.get(value);
  return definition?.kind === "coerce.to_externref" ? definition.value : value;
}

/**
 * The name `call` calls, when it is `o.m(…)`: the dispatcher's call of a [[Get]] of a constant key on its receiver, or
 * (#9204) of an `if` that makes that [[Get]], and (#9231) that receiver, only where its answer is not known.
 */
export function methodNameOfCall(call: Call, definitions: ReadonlyMap<IrValueId, IrInstr>): string | undefined {
  const receiver = uncoerced(call.args[0]!, definitions);
  const behindIf = (value: IrValueId): IrValueId => {
    const definition = definitions.get(value);
    return definition?.kind === "if" ? definition.thenValue : value;
  };
  const got = definitions.get(behindIf(uncoerced(call.args[1]!, definitions)));
  if (got?.kind !== "dyn.member_get" || (got.recv !== receiver && got.recv !== behindIf(receiver))) return undefined;
  return constantKeyOf(definitions, got.key);
}

/** (#8157) A native getter's call: the kernel runs its algorithm over the call's `this`. */
const nativeGetter: Algorithm = (_, { callee, receiver }, result) => [
  realmCall("js.object.call-getter", [callee, receiver], result),
];

/**
 * (#8157) One rung for every native getter of the program's families, (#8571) one held by name where the source spells
 * it: one membership test, one call. (#9214) %ThrowTypeError%, the getter of strict `arguments.callee`, is every realm's.
 */
function nativeGetterRungs(program: LegalizationProgram): BuiltinRung[] {
  const ids = [
    throwTypeError,
    ...NATIVE_GETTER_IDS.filter(([family]) => holdsFamily(program, family)).flatMap(([, held]) => held),
    ...NAMED_BUFFER_GETTERS.filter((row) => holdsFamily(program, row.family) && heldAsValue(program, row)).map(
      ({ id }) => id,
    ),
    ...(reachesIteratorPrototype(program) ? ITERATOR_GETTER_IDS : []),
    ...(holdsFamily(program, "regexp") ? spelledLegacyGetters(program.objects) : []),
  ];
  // A descriptor can expose any held @@species getter. TypedArray is reached
  // through the concrete constructors, not through a global of its own.
  if (holdsFamily(program, "symbol")) {
    for (const name of SPECIES_CONSTRUCTORS) {
      const family = name === "TypedArray" ? "typedArray" : realmConstructorId(name)?.family;
      if (family && holdsFamily(program, family)) ids.push(speciesGetterId(name));
    }
  }
  const nativeRung = identityRung(ids, nativeGetter, { key: "native-getter" });
  const flags = regexpGetterId("flags");
  if (!holdsFamily(program, "proxy") || !ids.includes(flags)) return [nativeRung];
  return [identityRung(flags, flagsThroughProxy(nativeGetter), { key: "proxy-regexp-flags" }), nativeRung];
}

const OBJECT_PROTOTYPE_ALGORITHMS: Readonly<Record<NativeObjectPrototypeMethod, Algorithm>> = {
  hasOwnProperty: (b, call, r) => ownProperty(b, call, "hasOwnProperty", r),
  isPrototypeOf: prototypeOf,
  propertyIsEnumerable: (b, call, r) => ownProperty(b, call, "propertyIsEnumerable", r),
  ...OBJECT_ACCESSOR_ALGORITHMS,
};

/** `slice` of either buffer that owns its bytes. */
const bufferSliceRung = (name: ByteBuffer): BuiltinRung =>
  identityRung(realmMethodId(`${name}.prototype`, "slice"), (b, call, r) => bufferSlice(b, call, name, r), {
    name: "slice",
  });

/** (#8692, #8929) `resize`, or a shared buffer's `grow`. */
const bufferResizeRung = (owner: ByteBuffer): BuiltinRung => {
  const name = BUFFER_RESIZE_METHODS[owner];
  return identityRung(realmMethodId(`${owner}.prototype`, name), (b, call, r) => bufferResize(b, call, owner, r), {
    name,
  });
};

/** (#8083) Array's statics: IsArray reads no `this`, the others construct theirs. */
const ARRAY_STATIC_ALGORITHMS = { isArray, from: arrayFrom, of: arrayOf, fromAsync: arrayFromAsync };

/** (#8098) %TypedArray%'s statics, each constructing its result from its `this`. */
const TYPED_ARRAY_STATIC_ALGORITHMS = { from: typedArrayFrom, of: typedArrayOf };

const ARRAY_ALGORITHMS = {
  at: arrayAt(arrayLikeElements),
  concat: arrayConcat,
  pop: arrayPop,
  push: arrayPush,
  indexOf: arrayIndexOf(arrayLikeElements),
  includes: arrayIncludes(arrayLikeElements),
  lastIndexOf: arrayLastIndexOf(arrayLikeElements),
  join: arrayJoin(arrayLikeElements),
  toLocaleString: arrayToLocaleString,
  forEach: arrayCallback("forEach", arrayLikeElements),
  every: arrayCallback("every", arrayLikeElements),
  some: arrayCallback("some", arrayLikeElements),
  find: arrayCallback("find", arrayLikeElements),
  findIndex: arrayCallback("findIndex", arrayLikeElements),
  findLast: arrayCallback("findLast", arrayLikeElements),
  findLastIndex: arrayCallback("findLastIndex", arrayLikeElements),
  filter: arrayCallback("filter", arrayLikeElements),
  map: arrayCallback("map", arrayLikeElements),
  reduce: arrayReduce("reduce", UP)(arrayLikeElements),
  reduceRight: arrayReduce("reduceRight", DOWN)(arrayLikeElements),
  copyWithin: arrayCopyWithin,
  fill: arrayFill,
  shift: arrayShift,
  unshift: arrayUnshift,
  slice: arraySlice,
  splice: arraySplice,
  flat: arrayFlat,
  flatMap: arrayFlatMap,
  reverse: arrayReverse,
  sort: arraySort(arrayLikeElements),
  toReversed: arrayToReversed,
  toSorted: arrayToSorted,
  toSpliced: arrayToSpliced,
  with: arrayWith,
  keys: arrayIteratorMethod("keys", arrayLikeElements),
  values: arrayIteratorMethod("values", arrayLikeElements),
  entries: arrayIteratorMethod("entries", arrayLikeElements),
};

/** The methods of an ArrayBuffer and a DataView. */
const bufferRungs = (program: LegalizationProgram): BuiltinRung[] => [
  bufferSliceRung("ArrayBuffer"),
  bufferResizeRung("ArrayBuffer"),
  ...(Object.keys(BUFFER_TRANSFER_MODE) as BufferTransferMethod[]).map((name) =>
    identityRung(realmMethodId("ArrayBuffer.prototype", name), (b, call, r) => bufferTransfer(b, call, name, r), {
      name,
    }),
  ),
  identityRung(realmMethodId("ArrayBuffer.prototype", "sliceToImmutable"), immutableSlice, {
    name: "sliceToImmutable",
  }),
  identityRung(realmMethodId("ArrayBuffer", BUILTIN_RUNG_NAMES.arrayBufferIsView), isView, {
    name: BUILTIN_RUNG_NAMES.arrayBufferIsView,
    thisless: true,
  }),
  // A BigInt element's accessor is a rung where the program holds BigInts, which its name brings.
  ...BUILTIN_RUNG_NAMES.dataView
    .filter((name) => !DATA_VIEW_ACCESSES[name].bigint || holdsFamily(program, "bigint"))
    .map((name) =>
      identityRung(realmMethodId("DataView.prototype", name), (b, call, r) => dataViewMethod(b, call, name, r), {
        name,
      }),
    ),
];

/** The statics and methods of the TypedArrays, and those Uint8Array has of its own. */
const typedArrayRungs = (): BuiltinRung[] => [
  ...BUILTIN_RUNG_NAMES.typedArrayStatics.map((name) =>
    identityRung(realmMethodId("TypedArray", name), TYPED_ARRAY_STATIC_ALGORITHMS[name], { name }),
  ),
  ...BUILTIN_RUNG_NAMES.typedArray.map((name) =>
    identityRung(realmMethodId("TypedArray.prototype", name), (b, call, r) => typedArrayMethod(b, call, name, r), {
      name,
    }),
  ),
  ...BUILTIN_RUNG_NAMES.uint8ArrayStatics.map((name) =>
    identityRung(realmMethodId("Uint8Array", name), UINT8_ARRAY_STATIC_ALGORITHMS[name], { name }),
  ),
  ...BUILTIN_RUNG_NAMES.uint8Array.map((name) =>
    identityRung(realmMethodId("Uint8Array.prototype", name), UINT8_ARRAY_METHOD_ALGORITHMS[name], { name }),
  ),
];

const defaultIteration: Partial<Record<string, string>> = COLLECTION_DEFAULT_ITERATION;

/**
 * (#7933) The methods of the keyed collections, and (#9201) Map.groupBy. (#9795) An iteration of a collection below a proxy
 * calls the default one through the value that the proxy answers.
 */
const collectionRungs = (program: LegalizationProgram): BuiltinRung[] => [
  ...KEYED_COLLECTIONS.flatMap((collection) =>
    nativeCollectionMembers(collection).map(([name, method]) =>
      identityRung(
        realmMethodId(`${collection.name}.prototype`, method),
        (b, call, r) => collectionMethod(b, collection, method, call, r),
        {
          name,
          realmCalls: madeObjectKinds(program).includes("proxy") && method === defaultIteration[collection.name],
        },
      ),
    ),
  ),
  identityRung(MAP_GROUP_BY_ID, mapGroupBy, { name: MAP_GROUP_BY, thisless: true }),
];

const dateRungs = (): BuiltinRung[] => [
  identityRung(DATE_NOW_ID, dateNow, { name: BUILTIN_RUNG_NAMES.dateNow, thisless: true }),
  identityRung(DATE_UTC_ID, dateUTC, { name: BUILTIN_RUNG_NAMES.dateUTC, thisless: true }),
  identityRung(realmMethodId("Date", DATE_PARSE_METHOD), dateParse, { name: DATE_PARSE_METHOD, thisless: true }),
  ...BUILTIN_RUNG_NAMES.dateTime.map((name) =>
    identityRung(realmMethodId("Date.prototype", name), (b, call, r) => dateTimeMethod(b, call, name, r), { name }),
  ),
  identityRung(realmMethodId("Date.prototype", DATE_TO_JSON), dateToJson, { name: DATE_TO_JSON }),
  ...DATE_FIELD_METHODS.map((name) =>
    identityRung(realmMethodId("Date.prototype", name), (b, call, r) => dateFieldMethod(b, call, name, r), { name }),
  ),
];

/** (#8589) The algorithm of each function under a well-known symbol that a realm holds where the source reads its key. */
const SPELLED_VALUE_ALGORITHMS: ReadonlyMap<string, Algorithm> = new Map([
  [HAS_INSTANCE_ID, functionHasInstance],
  [DATE_TO_PRIMITIVE_ID, dateToPrimitive],
  [ITERATOR_DISPOSE_ID, iteratorDispose],
  [ASYNC_ITERATOR_DISPOSE_ID, asyncIteratorDispose],
]);

/** A rung asks for a callee, so the program has functions (`heldSpelledValues`). */
const spelledValueRungs = (program: LegalizationProgram): BuiltinRung[] =>
  spelledValuesRead(heldSpelledValues(program, ["function"]), program.objects).flatMap((id) => {
    const algorithm = SPELLED_VALUE_ALGORITHMS.get(id);
    return algorithm === undefined ? [] : [identityRung(id, algorithm, {})];
  });

/**
 * (#7557) Every built-in the realm of `program` may hold that a call can answer, in the order a call tests them: the
 * Object.prototype methods whose names the source spells, string methods where it holds String.prototype, the
 * conversion methods (`conversionMethods`), `Array.isArray` and the Array.prototype algorithms where it holds the Array
 * family, (#7933) the keyed collections' methods where it names a collection, (#8038) %GeneratorPrototype%'s where it
 * holds a generator, (#8071) the Promise family's, (#8157) the native getters of its families where it reads a property
 * descriptor, the statics it reads as values, and `Function.prototype` (whose call answers `undefined`) where it holds
 * the Function family.
 */
export function heldBuiltinRungs(program: LegalizationProgram): readonly BuiltinRung[] {
  if (program.sourceBuiltins) return program.sourceBuiltins().rungs;
  const { objects } = program;
  // An algorithm that converts objects is refused in a program that names `Symbol` without holding the realm's: such a
  // program has no rung for it, whose refusal in the realm's built-in caller no function would own.
  const convertsObjects = !namesUnheldSymbol(objects);
  return [
    ...BUILTIN_RUNG_NAMES.methods
      .filter((name) => objects.prototypeMethodNames.has(name))
      .map((name) => identityRung(objectPrototypeMethodId(name), OBJECT_PROTOTYPE_ALGORITHMS[name], { name })),
    ...(objects.methodValues.has(PROTO_KEY) || objects.readsListedNames
      ? [identityRung(PROTO_GETTER_ID, protoGetter, {})]
      : []),
    ...(objects.methodValues.has(PROTO_KEY) ? [identityRung(PROTO_SETTER_ID, protoSetter, {})] : []),
    ...(holdsFamily(program, "wrapper")
      ? BUILTIN_RUNG_NAMES.numberPredicates.map((name) =>
          identityRung(realmMethodId("Number", name), (b, call, r) => numberPredicate(b, call, name, r), {
            name,
            thisless: true,
          }),
        )
      : []),
    ...(objects.wrappers.has("String")
      ? BUILTIN_RUNG_NAMES.string.map((name) =>
          identityRung(wrapperMethodId("String", name), (b, call, r) => stringMethod(b, call, name, r), {
            name,
            ofString: true,
          }),
        )
      : []),
    ...(holdsFamily(program, "date") ? dateRungs() : []),
    ...(holdsFamily(program, "error")
      ? [
          identityRung(ERROR_IS_ERROR_ID, isError, { name: BUILTIN_RUNG_NAMES.errorIsError, thisless: true }),
          ...(objects.methodValues.has(ERROR_STACK)
            ? [
                identityRung(ERROR_STACK_GETTER_ID, errorStackGetter, {}),
                identityRung(ERROR_STACK_SETTER_ID, errorStackSetter, {}),
              ]
            : []),
          ...(objects.methodValues.has(ERROR_CAPTURE_STACK_TRACE)
            ? [identityRung(ERROR_CAPTURE_STACK_TRACE_ID, captureStackTrace, { thisless: true })]
            : []),
        ]
      : []),
    ...(holdsFamily(program, "buffer") ? bufferRungs(program) : []),
    ...(holdsFamily(program, "sharedBuffer")
      ? [bufferSliceRung("SharedArrayBuffer"), bufferResizeRung("SharedArrayBuffer")]
      : []),
    ...(holdsFamily(program, "typedArray") ? typedArrayRungs() : []),
    ...REALM_OBJECT_ROWS.filter((object) => holdsFamily(program, object.family)).flatMap((object) =>
      object.methods.flatMap((name) => {
        const id = realmMethodId(object.name, name);
        const algorithm = REALM_OBJECT_ALGORITHMS.get(id);
        return algorithm === undefined ? [] : [identityRung(id, algorithm, { name, thisless: true })];
      }),
    ),
    // (#8363) The serializer converts objects.
    ...(holdsFamily(program, "json") && convertsObjects
      ? [identityRung(realmMethodId("JSON", "stringify"), jsonStringify, { name: "stringify", thisless: true })]
      : []),
    // (#8142) The wrapper constructors called through a value (`[].map(String)`).
    ...heldConstructorRungs(program),
    ...realmCodeRungs(program),
    ...abstractConstructorRungs(program),
    // (#9249) A setter stores into any object, and a program that asks an iterator for its `constructor` hardly writes one:
    // the setters of every program with an iterator would more than double it (19 KB to 47).
    ...(reachesIteratorSetters(program)
      ? ITERATOR_PROTOTYPE_ACCESSORS.filter(([name]) => name === "constructor" || holdsFamily(program, "symbol")).map(
          ([name]) => identityRung(iteratorAccessorId("set", name), iteratorSetter(name), {}),
        )
      : []),
    // (#7732) `BigInt` called through a value (`var f = BigInt; f(s)`).
    ...(holdsFamily(program, "bigint")
      ? [
          identityRung(BIGINT_ID, (b, call, r) => bigintOf(b, call.instr, call.args[0], r), {
            name: BUILTIN_RUNG_NAMES.bigint,
            thisless: true,
          }),
        ]
      : []),
    // (#8502) Its statics are reached through `BigInt` alone, which a program with BigInt literals need not read.
    ...(convertsObjects && holdsFamily(program, "bigint") && objects.methodValues.has(BUILTIN_RUNG_NAMES.bigint)
      ? BIGINT_STATICS.map((name) =>
          identityRung(realmMethodId("BigInt", name), bigintAsWidth(name === "asIntN"), { name, thisless: true }),
        )
      : []),
    // (#8572) The global functions of a string called through a value (`["%41"].map(decodeURI)`), (#9162) isNaN and isFinite.
    ...(holdsFamily(program, "globalFunction")
      ? [
          ...REALM_STRING_FUNCTION_NAMES.map((name) =>
            identityRung(heldGlobalFunction(name)!, heldStringFunction(name), { name, thisless: true }),
          ),
          ...GLOBAL_NUMBER_PREDICATES.map((name) =>
            identityRung(GLOBAL_FUNCTION_IDS.get(name)!, globalNumberPredicate(name), { name, thisless: true }),
          ),
        ]
      : []),
    // (#7934) `Symbol` called through a value.
    ...(holdsFamily(program, "symbol")
      ? [
          identityRung(SYMBOL_ID, (b, call, r) => symbolOf(b, call.instr, call.args[0], r), {
            name: BUILTIN_RUNG_NAMES.symbol,
            thisless: true,
          }),
          // (#8994) The conversion of a Symbol object calls it, (#9723) or what reads its key.
          ...(canMakeWrapper(objects, "Symbol") || readsSymbolKey(objects, "toPrimitive")
            ? [identityRung(SYMBOL_TO_PRIMITIVE_ID, symbolToPrimitive, {})]
            : []),
          ...SYMBOL_STATICS.map((name) =>
            identityRung(realmMethodId("Symbol", name), name === "for" ? symbolFor : symbolKeyFor, {
              name,
              thisless: true,
            }),
          ),
        ]
      : []),
    ...(objects.wrappers.has("Number")
      ? BUILTIN_RUNG_NAMES.number.filter((name) => objects.prototypeMethodNames.has(name)).map(numberMethodRung)
      : []),
    ...localeStringRungs(program),
    ...BUILTIN_RUNG_NAMES.conversions.flatMap((name) =>
      conversionMethods(program, name).map(
        ({ ids, key, test }): BuiltinRung => ({
          name,
          ids,
          key,
          test: (b, { instr, callee, receiver, radix, detached }) =>
            test(b, { instr, method: callee, receiver, radix, detached }),
        }),
      ),
    ),
    ...(holdsFamily(program, "array")
      ? [
          ...BUILTIN_RUNG_NAMES.arrayStatics.map((name) =>
            identityRung(realmMethodId("Array", name), ARRAY_STATIC_ALGORITHMS[name], {
              name,
              thisless: name === "isArray",
            }),
          ),
          ...BUILTIN_RUNG_NAMES.array.map((name) =>
            identityRung(realmMethodId("Array.prototype", name), ARRAY_ALGORITHMS[name], { name }),
          ),
        ]
      : []),
    ...(holdsFamily(program, "regexp")
      ? [
          ...REGEXP_SYMBOL_METHODS.filter(({ name }) => reachesSymbol(objects, name)).map(({ name, id }) =>
            identityRung(id, REGEXP_SYMBOL_ALGORITHMS[name], {}),
          ),
          identityRung(REGEXP_COMPILE_ID, regexpCompile, { name: REGEXP_COMPILE_METHOD }),
          identityRung(REGEXP_TEST_ID, regexpTest, { name: REGEXP_TEST_METHOD }),
          identityRung(REGEXP_ESCAPE_ID, regexpEscape, { name: REGEXP_ESCAPE_METHOD, thisless: true }),
          identityRung(REGEXP_EXEC_ID, regexpExec, { name: REGEXP_EXEC_METHOD }),
          ...regexpInputRungs(objects),
        ]
      : []),
    ...(holdsFamily(program, "collection") ? collectionRungs(program) : []),
    ...(holdsFamily(program, "weakHolder")
      ? WEAK_HOLDERS.flatMap(({ name: holder, methods }) =>
          methods.map(([name]) =>
            identityRung(
              realmMethodId(`${holder}.prototype`, name),
              (b, call, r) => weakHolderMethod(b, holder, name, call, r),
              { name },
            ),
          ),
        )
      : []),
    ...(holdsFamily(program, "generator")
      ? GENERATOR_METHODS.map((name) =>
          identityRung(realmMethodId("GeneratorPrototype", name), (b, call, r) => generatorMethod(b, name, call, r), {
            name,
          }),
        )
      : []),
    // (#8386) %AsyncGeneratorPrototype%'s methods, the @@asyncIterator it inherits, which answers its `this`, and the
    // drivers of a generator's queue.
    ...(holdsFamily(program, "asyncGenerator")
      ? [
          ...GENERATOR_METHODS.map((name) =>
            identityRung(
              realmMethodId("AsyncGeneratorPrototype", name),
              (b, call, r) => asyncGeneratorMethod(b, name, call, r),
              { name },
            ),
          ),
          identityRung(ASYNC_ITERATOR_PROTOTYPE_ITERATOR_ID, (_, call, r) => [carried(call.receiver, r)], {}),
          ...ASYNC_GENERATOR_ALGORITHMS.map(({ id, algorithm }) => identityRung(id, algorithm, {})),
        ]
      : []),
    ...heldIteratorNexts(program).map(([id, next]) => identityRung(id, next, { name: "next" })),
    ...(holdsFamily(program, "lazyIterator") ? lazyIteratorRungs(objects) : []),
    // (#8358) %IteratorPrototype%'s helpers.
    ...(reachesIteratorPrototype(program)
      ? Object.entries(EAGER_HELPERS).flatMap(([name, helper]) =>
          // (#9039) Without a name, like the lazy ones: an Array's sites would each hold the body.
          !ARRAY_NAMED_HELPERS.has(name)
            ? [iteratorHelperRung(name, helper, { name })]
            : reachesIteratorMethod(objects, name)
              ? [iteratorHelperRung(name, helper, {})]
              : [],
        )
      : []),
    // (#8119) %IteratorPrototype%[@@iterator], which answers its `this`, where the source spells its key.
    ...(holdsIteratorPrototype(program) && objects.iteratorKey
      ? [identityRung(ITERATOR_PROTOTYPE_ITERATOR_ID, (_, call, r) => [carried(call.receiver, r)], {})]
      : []),
    ...spelledValueRungs(program),
    // (#8129) String.prototype[@@iterator], where the source spells its key.
    ...(holdsFamily(program, "stringIterator") && objects.iteratorKey
      ? [identityRung(STRING_ITERATOR_ID, stringIteratorMethod, {})]
      : []),
    // (#8157) The native getters, held as values through a property descriptor's `get`, and (#9545) by a key the program
    // computes for a member of RegExp.
    ...(objects.readsDescriptors || objects.regexpLegacyNames === REGEXP_LEGACY_NAMES
      ? nativeGetterRungs(program)
      : []),
    ...(holdsFamily(program, "proxy")
      ? [
          identityRung(realmMethodId("Proxy", "revocable"), revocable, { name: "revocable", thisless: true }),
          identityRung(REVOKER_ID, revokeProxy, {}),
        ]
      : []),
    // (#8071) `then` and `catch`, and the resolving functions' built-ins, which only the realm's caller reaches.
    ...(holdsFamily(program, "promise")
      ? PROMISE_ALGORITHMS.map(({ id, algorithm, ...named }) => identityRung(id, algorithm, named))
      : []),
    // (#8565) A stack's disposal calls the disposer of a resource that is another stack.
    ...DISPOSABLE_STACK_FAMILIES.filter((family) => holdsFamily(program, family)).flatMap((family) => {
      const { prototype, methods, disposer } = DISPOSABLE_STACKS[family];
      return methods.map((name) =>
        identityRung(realmMethodId(prototype, name), (b, call, r) => disposableStackMethod(b, family, name, call, r), {
          name,
          realmCalls: name === disposer,
        }),
      );
    }),
    // (#8333) Await's closures, which the start of an async function creates.
    ...(holdsFamily(program, "asyncFunction")
      ? AWAIT_ALGORITHMS.map(({ id, algorithm }) => identityRung(id, algorithm, {}))
      : []),
    // (#8586) The keyed combinators' element functions, which those create.
    ...(holdsFamily(program, "keyedPromise")
      ? KEYED_ELEMENT_ALGORITHMS.map(({ id, algorithm }) => identityRung(id, algorithm, {}))
      : []),
    ...[...objects.staticValues].flatMap((value): BuiltinRung[] => {
      const native = nativeObjectStatic(value)?.name;
      return native === undefined
        ? []
        : [
            {
              name: native,
              thisless: true,
              ids: [objectStaticId(native)],
              test: (b, call) => objectStaticTest(b, call, native),
            },
          ];
    }),
    ...(holdsFamily(program, "function")
      ? [
          identityRung(
            FUNCTION_PROTOTYPE_ID,
            (b, call, r) => [b.intrinsic(call.instr, "js.value.undefined", [], r)],
            {},
          ),
        ]
      : []),
  ];
}

/** (#9364) `f.apply(x, …)` of `instr` with the arguments an entry took as `vector`, which is null where it has none. */
const callForwarding = (b: ObjectStaticBuilders, instr: Call, vector: IrValueId): Arm => {
  const [fn, , thisArg] = instr.args as [IrValueId, IrValueId, IrValueId];
  const without: Arm = (r) => [
    {
      ...instr,
      target: irClosureMethodReference(0),
      args: [thisArg, fn],
      prototypeMethod: undefined,
      result: r,
      resultType: CARRIER,
    },
  ];
  return (r) => {
    const none = b.fresh();
    return [
      { kind: "unary", op: "ref.is_null", rand: vector, result: none, resultType: BOOLEAN },
      b.branch(none, without, callWithList(fn, thisArg)(vector), r, CARRIER),
    ];
  };
};

/**
 * Methods whose algorithm is short, or needs what only the site knows: a call of them stays at the site, however often the
 * program calls them. Those that look an entry up are longer, and share from more calls on (`objects/shared-names.ts`).
 */
const SITE_METHODS: ReadonlySet<string> = new Set([
  ...["apply", "bind", "call"],
  ...["charAt", "charCodeAt", "get", "includes", "indexOf", "isArray", "push", "test"],
]);

const rungsNamed = (program: LegalizationProgram, name: string): BuiltinRung[] =>
  heldBuiltinRungs(program).filter((rung) => rung.name === name);

/** (#9600) Whether the calls of a method `name` share a function: a built-in has it, and the program calls it repeatedly. */
const sharesMethod = (program: LegalizationProgram, name: string): boolean =>
  program.sharedNames?.methods.has(name) === true &&
  program.objects.functions &&
  !SITE_METHODS.has(name) &&
  rungsNamed(program, name).length > 0;

/** (#9600) The body of the shared function whose own call is `instr`: a method's or (#10031) a borrowed method's. */
export function sharedMethodCall(
  b: ObjectStaticBuilders,
  instr: Call,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  { name, access }: Pick<NamedAccess, "name" | "access">,
): IrInstr[] {
  const call = { ...instr, target: irClosureMethodReference(instr.args.length - 2) };
  return methodCallByName(b, call, { name, detached: access === "borrowed" }, definitions, false, undefined) ?? [call];
}

/**
 * (#10031) The call of a value that is probably the built-in method `name`, by the function that the program's calls of
 * the borrowed method share: it asks the callee, and leaves any other to the dispatcher. `undefined` where no value of
 * the program can be such a method.
 */
function borrowedMethodCall(
  b: ObjectStaticBuilders,
  instr: Call,
  name: string | undefined,
  args: readonly IrValueId[],
  result: IrValueId,
): IrInstr | undefined {
  if (name === undefined || !b.program.objects.functions) return undefined;
  if (!rungsNamed(b.program, name).some((rung) => heldAsValue(b.program, rung))) return undefined;
  return sharedNamedCall(instr, { access: "borrowed", name, arity: args.length - 2 }, args, result);
}

/**
 * The legalized dispatcher call, where its callee may be a built-in the realm holds: (#9600) the call of the function
 * that the program's calls of the method share, or the site's rungs (the module
 * doc), each answering where the callee is it (`builtinMethodChain`), else the call as it was (or, without a
 * dispatcher, the run-time abort of a function value and the TypeError of any other); `undefined` for any other call.
 */
export function dynamicPrototypeMethodCall(
  b: ObjectStaticBuilders,
  instr: Call,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  guardSourceEntries: boolean,
  ownArguments: ReadonlyMap<IrValueId, Call>,
): IrInstr[] | undefined {
  if (closureMethodArity(instr.target.name) === undefined) return undefined;
  const name = methodNameOfCall(instr, definitions);
  const arity = instr.args.length - 2;
  if (name !== undefined && sharesMethod(b.program, name)) {
    const shared = sharedNamedCall(instr, { access: "call", name, arity }, instr.args, instr.result!);
    // Only the call site knows its source candidates. Keep the shared function as the miss path.
    return guardSourceEntries && instr.prototypeMethod
      ? [{ ...shared, prototypeMethod: instr.prototypeMethod, sharedMethodArity: arity }]
      : [shared];
  }
  const creation = arity === 2 ? ownArguments.get(instr.args[3]!) : undefined;
  const borrowed = builtinOfCandidate(instr.prototypeMethod);
  const method = { name, detached: name === undefined, borrowed };
  if (borrowed === undefined) return methodCallByName(b, instr, method, definitions, guardSourceEntries, creation);
  // Later passes look for the source functions a hint names, so a built-in's ends here.
  const call = { ...instr, prototypeMethod: undefined };
  const direct = method.detached ? borrowedMethodCall(b, call, borrowed, call.args, call.result!) : undefined;
  if (direct) return [direct];
  return (
    methodCallByName(b, call, method, definitions, guardSourceEntries, creation) ??
    (b.program.objects.functions ? [call] : undefined)
  );
}

/** The method a call names, if it names one; `detached`: not as a member of its receiver; `borrowed`: what `call` calls. */
interface CalledMethod {
  readonly name: string | undefined;
  readonly detached: boolean;
  readonly borrowed?: string;
}

/** The rungs a call of `method` may meet, tested one after the other, before the dispatcher. */
function methodCallByName(
  b: ObjectStaticBuilders,
  instr: Call,
  { name, detached, borrowed }: CalledMethod,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  guardSourceEntries: boolean,
  creation: Call | undefined,
): IrInstr[] | undefined {
  const [receiver, callee, ...args] = instr.args as [IrValueId, IrValueId, ...IrValueId[]];
  // The dispatcher reaches the installed built-in caller, which answers what no name selects.
  if (name === undefined && b.program.sharedBuiltinCaller) return undefined;
  const radix = args.length > 0 ? radixArgument(definitions, args[0]!) : undefined;
  const call: BuiltinCall = { instr, callee, receiver, args, radix, detached };
  const atSite = (rung: BuiltinRung): boolean =>
    (name === undefined ? rung.thisless === true : rung.name === name) && (!detached || heldAsValue(b.program, rung));
  // (#8624) A direct string call leaves the site to the receivers that are no string.
  const readsStringMethod =
    b.program.stringMethodsArePristine !== true ||
    b.kinds.kindsOf(receiver).includes("string") ||
    b.program.objects.mayHoldStringObjects;
  const held = heldBuiltinRungs(b.program).filter(atSite);
  const tests = [
    ...charCodeSiteTests(b, call, name),
    ...held
      .filter((rung) => rung.ofString !== true || readsStringMethod || heldAsValue(b.program, rung))
      .map((rung) => () => rung.test(b, call)),
  ];
  // (#10031) The realm's caller holds this one apart from the rungs, as no site that calls a member by the name tests it.
  // Packages borrow it as often as Object.prototype's, so it goes before the `toString` of every kind of object.
  if (detached && name === "toString")
    tests.unshift(() => functionMethodTest(b, instr, name, callee, (result) => functionToString(b, call, result)));
  // Function.prototype.call uses its first argument as this and forwards the remaining fixed operands.
  // The lookup and argument effects have already run; a replacement method uses the original call.
  if (name === "call" && args.length > 0 && b.program.sharedBuiltinCaller && b.program.objects.functions) {
    const [thisArg, ...forwarded] = args as [IrValueId, ...IrValueId[]];
    tests.push(() =>
      functionMethodTest(b, instr, "call", callee, (result) => [
        borrowedMethodCall(b, instr, borrowed, [thisArg, receiver, ...forwarded], result) ?? {
          ...instr,
          target: irClosureMethodReference(forwarded.length),
          args: [thisArg, receiver, ...forwarded],
          prototypeMethod: guardSourceEntries
            ? sourceEntryCandidate(definitions.get(uncoerced(receiver, definitions)))
            : undefined,
          result,
          resultType: CARRIER,
        },
      ]),
    );
  }
  // (#9364) Function.prototype.apply of the function's own arguments, which it takes as the vector they came in.
  if (creation)
    tests.push(() => functionMethodTest(b, instr, "apply", callee, callForwarding(b, instr, creation.args[0]!)));
  // With no source dispatcher, a held static may still be a callable with an unavailable algorithm.
  // The same fallback distinguishes that function from a non-callable value.
  if (
    tests.length === 0 &&
    (b.program.objects.functions ||
      (held.length === 0 &&
        ![...b.program.objects.staticValues].some((value) => nativeObjectStatic(value) === undefined)))
  )
    return undefined;
  const otherwise = (r: IrValueId): IrInstr[] => {
    if (creation) {
      const list = b.fresh();
      return [
        { ...creation, result: list, resultType: CARRIER },
        { ...instr, args: [receiver, callee, args[0]!, list], result: r, resultType: CARRIER },
      ];
    }
    if (b.program.objects.functions) return [{ ...instr, result: r, resultType: CARRIER }];
    const callable = b.callable(instr, callee);
    return [
      ...callable.instrs,
      b.branch(
        callable.cond,
        (s) => b.abort(instr, "call of a different builtin through a method value", s),
        (s) => typeErrorAnswer(b, instr, "Value is not callable", s),
        r,
        CARRIER,
      ),
    ];
  };
  return builtinMethodChain(b, tests, otherwise, CARRIER)(instr.result!);
}
