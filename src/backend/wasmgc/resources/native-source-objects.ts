// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O1) The public source-object functions on the realm. A source program reaches an ordinary object only
 * through the `js.object.*` contracts (`ordinary-object-callables.ts`); each contract it calls binds one function
 * here, whose signature is the contract's and whose algorithm is the realm's own. A row either
 *   - adapts the realm (`create-default`, `get`, (#7354 O3) `set`, (#7354 O2b) `has`, (#7354 F1b) `init-function`,
 *     (#7354 C2) `create-with-prototype`, `inherits`, (#7377) `for-in-keys` and its list's `key-list-length`,
 *     `key-list-get`, (#7697) `parse-int`, `parse-float`):
 *     a function this module reserves, with the contract's signature and a body (`source-object-bodies.ts`,
 *     `source-function-object-bodies.ts`, `own-key-walk-bodies.ts`, `argument-vector-bodies.ts`,
 *     `parse-number-bodies.ts`) over the realm's storage, kernel, descriptor and string-number packs; or
 *   - binds a realm function as it is (`define-data`, (#7354 O2) `define-accessor`: the descriptor pack's public
 *     defines; (#7354 O4)
 *     `create-type-error`: the invocation substrate's TypeError constructor; (#7354 O1) `create-null`: the storage's
 *     OrdinaryObjectCreate(null)).
 * A contract without a row here has no native source provider yet. (#7354 O1) An adapter that reads descriptors calls
 * the record helpers (`RecordHelpers`), reserved once and only for a program that calls such a contract.
 */
import {
  bindArgumentDefinition,
  argumentCellAccessDefinition,
} from "../../../runtime/wasmgc/values/mapped-argument-bodies.js";
import {
  ASCII_TOKEN_REGION_BITMAP,
  ASCII_TOKEN_REGION_PARAMETERS,
} from "../../../shared/contracts/ascii-token-region.js";
import { ASCII_WORD_ENTRY_BITMAP, ASCII_WORD_ENTRY_PARAMETERS } from "../../../shared/contracts/ascii-word-entry.js";
import { GENERATOR_PROTOTYPE_ID, GLOBAL_OBJECT_ID } from "../../../runtime/contracts/native-realm-catalog.js";
import { JSON_PARSE_ERRORS } from "../../../runtime/wasmgc/values/json-parse-errors.js";
import {
  FRESH_RECORD_OPERANDS,
  SHARED_RECORD_INITIALIZER,
  DISTINCT_RECORD_INITIALIZER,
  type FreshRecordInitializer,
} from "../../../shared/contracts/ordinary-record-layout.js";
import { buildFreshOrdinaryRecordDefinition } from "../../../runtime/wasmgc/values/fresh-ordinary-record-body.js";
import type {
  FunctionReservation,
  GlobalReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import { WELL_KNOWN_SYMBOL_DESCRIPTIONS } from "../../../runtime/wasmgc/values/symbol-realm-bodies.js";
import type { NativeSymbolCarrierReservations } from "./native-symbol-carrier.js";
import type { reserveNativeRealmSymbols } from "./native-realm-symbols.js";
import { DATE_UTC_DEFAULTS } from "../../../shared/contracts/date-utc.js";
import {
  buildI64ToStringRadixDefinition,
  buildWideBigIntToStringRadixDefinition,
} from "../../../runtime/wasmgc/values/bigint-to-string-bodies.js";
import {
  buildBigIntFromNumberDefinition,
  buildBigIntFromStringDefinition,
  buildBigIntToStringDefinition,
} from "../../../runtime/wasmgc/values/bigint-realm-bodies.js";
import type { NativeBigIntReservations } from "./native-bigint.js";
import type { BigIntCarrierTypes } from "../../../runtime/wasmgc/values/bigint-carrier-body.js";
import {
  buildDateCivilFromDays,
  buildDateDaysFromCivil,
  buildDateUTC,
} from "../../../runtime/wasmgc/values/date-calendar-bodies.js";
import { buildDateComponent } from "../../../runtime/wasmgc/values/date-component-body.js";
import {
  buildBuiltinFunctionGet,
  buildComputedPropertyKnown,
} from "../../../runtime/wasmgc/values/builtin-function-prototype-bodies.js";
import {
  createRealmDate,
  readRealmDateTime,
  writeRealmDateTime,
} from "../../../runtime/wasmgc/values/realm-date-bodies.js";
import { buildStringBuffer, buildStringBufferPut } from "../../../runtime/wasmgc/values/string-char-code-bodies.js";
import type { FuncHandle, Instr, ValType } from "../../../wasm/model/instructions.js";
import type { OrdinaryObjectRuntimeFeature, OwnKeyListContract } from "../../../ir/runtime/contracts/manifest.js";
import {
  buildSourceObjectCreateDefinition,
  buildSourceObjectCreateWithPrototypeDefinition,
  buildSourceObjectSetPrototypeLinkDefinition,
  buildSourceObjectGetPrototypeOfDefinition,
  buildSourceObjectInheritsDefinition,
  buildSourceObjectSetDefinition,
  buildSourceObjectHasDefinition,
  buildSourceObjectIntrinsicDefinition,
  buildSourceObjectHasOwnDefinition,
  buildSourceObjectUnheldDefinition,
  buildSourceKeyPathUnresolved,
  sourceObjectCreate,
  type SourceObjectCreateOperands,
  type SourceObjectDefinition,
} from "../../../runtime/wasmgc/values/source-object-bodies.js";
import {
  buildLinkConstructorHeritageDefinition,
  buildSourceFunctionInitDefinition,
  buildSourceFunctionIsConstructorDefinition,
} from "../../../runtime/wasmgc/values/source-function-object-bodies.js";
import {
  buildOrdinaryDataGroup,
  buildOrdinaryFourCopies,
  buildOrdinaryOwnDataRead,
} from "../../../runtime/wasmgc/values/ordinary-data-groups.js";
import { buildArrayTail } from "../../../runtime/wasmgc/values/array-tail-read-body.js";
import { buildForInKeysDefinition } from "../../../runtime/wasmgc/values/own-key-walk-bodies.js";
import { buildArgumentsObjectDefinition } from "../../../runtime/wasmgc/values/arguments-object-body.js";
import { argumentVectorElement, argumentVectorLength } from "../../../runtime/wasmgc/values/argument-vector-bodies.js";
import {
  buildToPropertyDescriptorDefinition,
  DESCRIPTOR_RECORD_LITERALS,
} from "../../../runtime/wasmgc/values/descriptor-record-bodies.js";
import {
  buildDescriptorDefineDefinition,
  buildDescriptorsDefineDefinition,
  buildDescriptorFieldsDefinition,
  buildOwnDescriptorDefinition,
  buildSetIntegrityDefinition,
  buildTestIntegrityDefinition,
  type ObjectStaticOperands,
} from "../../../runtime/wasmgc/values/object-static-bodies.js";
import { buildSourceClosurePrototypeDataRead } from "../../../runtime/wasmgc/values/hinted-data-get.js";
import { buildStringPrototypeDataRead } from "../../../runtime/wasmgc/values/string-prototype-data.js";
import {
  buildAdvanceAsciiPrefixDefinition,
  buildScannerLookaheadDefinition,
} from "../../../runtime/wasmgc/values/advance-ascii-prefix-body.js";
import { buildStringCharCodeAtDefinition } from "../../../runtime/wasmgc/values/string-char-code-at-body.js";
import { buildStringSplitDefinition } from "../../../runtime/wasmgc/values/realm-string-split.js";
import { buildRegExpLiteralReplaceProbe } from "../../../runtime/wasmgc/values/regexp-literal-replace-probe.js";
import { buildStringIndexOfDefinition } from "../../../runtime/wasmgc/values/string-index-of-body.js";
import { buildStringPrimitiveIndexDefinition } from "../../../runtime/wasmgc/values/string-exotic-bodies.js";
import { buildStringLastIndexOfDefinition } from "../../../runtime/wasmgc/values/string-last-index-of-body.js";
import { buildStringAffixDefinition, type StringAffix } from "../../../runtime/wasmgc/values/string-affix-body.js";
import { buildStringRepeatDefinition } from "../../../runtime/wasmgc/values/string-repeat-body.js";
import { buildStringSubstringDefinition } from "../../../runtime/wasmgc/values/string-substring-body.js";
import { buildCursorSliceAdvance } from "../../../runtime/wasmgc/values/cursor-slice-advance.js";
import { buildStringTrimDefinition } from "../../../runtime/wasmgc/values/string-trim-body.js";
import { flattenStringParam } from "../../../runtime/wasmgc/values/string-flatten-bodies.js";
import {
  buildParseFloatDefinition,
  buildParseIntDefinition,
  type ParseNumberBindings,
} from "../../../runtime/wasmgc/values/parse-number-bodies.js";
import {
  builtinTypeError,
  hasSourceClosureLayout,
  readBuiltinRealmGlobal,
} from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  nativeBuiltinFunctionOperands,
  nativeBuiltinFunctionSingletonBinding,
  nativeBuiltinFunctionSingletonBindings,
  type NativeBuiltinFunctionReservations,
} from "./native-builtin-functions.js";
import {
  BUFFER_FAMILY_CONTRACTS,
  DATE_PROTOTYPE_ID,
  NATIVE_REALM_CATALOG,
  NATIVE_VALUE_INTRINSICS,
  realmIntrinsicSelector,
  NATIVE_INTRINSIC_SELECTORS,
  SLOPPY_FUNCTION_OWN_CALLER_KEY,
  FUNCTION_PROTOTYPE_ID,
  OBJECT_PROTOTYPE_ID,
  REGEXP_EXEC_ID,
  REGEXP_PROTOTYPE_ID,
  REGEXP_TEST_ID,
  NATIVE_WRAPPER_CONSTRUCTORS,
  realmMethodId,
  type BufferFamilyContract,
  type UnheldKeys,
} from "../../../runtime/contracts/native-realm-catalog.js";
import {
  buildWrapperCreateDefinition,
  buildWrapperDataDefinition,
} from "../../../runtime/wasmgc/values/primitive-wrapper-bodies.js";
import { realmWrapperKinds, realmWrapperRepresentation, type NativeRealmWrappers } from "./native-realm-wrappers.js";
import {
  buildErrorToStringDefinition,
  buildHasBrandDefinition,
} from "../../../runtime/wasmgc/values/realm-family-bodies.js";
import {
  nativeArrayPrototypeGlobal,
  nativePartialOwnKeyReceivers,
  nativeRealmOwnKeyListDefinition,
  type NativeRealmArrays,
} from "./native-realm-arrays.js";
import { nativeBuiltinFunctionRequestDependencies } from "./native-builtin-function-requests.js";
import { nativeStringLiteralInstrs } from "./native-string-literals.js";
import { buildNumberExactDecimalBody } from "../../../runtime/wasmgc/values/number-exact-decimal-body.js";
import type { NativeErrorReservations } from "./native-errors.js";
import {
  nativeDescriptorStringWrapperType,
  type NativeObjectDescriptorReservations,
} from "./native-object-descriptors.js";
import type { NativeObjectLayoutReservations } from "./native-object-layouts.js";
import { COLLECTION_STORAGE_ROWS, type CollectionStorageDependencies } from "./native-realm-collections.js";
import { GENERATOR_STORAGE_ROWS, type GeneratorStorageDependencies } from "./native-realm-generators.js";
import { ITERATOR_STORAGE_ROWS, type IteratorStorageDependencies } from "./native-realm-iterators.js";
import { PROXY_ROWS, type ProxyDependencies } from "./native-realm-proxies.js";
import { PROMISE_ROWS, type PromiseDependencies } from "./native-realm-promises.js";
import type { NativeObjectStorageReservations } from "./native-object-storage.js";
import type { NativeValueReservations } from "./native-values.js";
import type { NativeStringFlattenReservations } from "./native-string-flatten.js";
import { reserveStringCase, fillStringCase } from "./native-string-case.js";
import { reserveJsonParser, fillJsonParser } from "./native-json-parse.js";
import {
  REALM_REGEXP_MATCHER_FIELD,
  type reserveNativeRealmRegExpMatch,
  type reserveNativeRealmRegExpResources,
} from "./native-realm-regexp.js";
import { heldRegExpAccessors } from "./native-realm-regexp-accessors.js";
import { withTypedArrayAccessOf, type NativeRealmBuffers } from "./native-realm-buffers.js";
import { buildRegExpLineTerminatorRange } from "../../../runtime/wasmgc/values/regexp-line-terminator-range.js";
import { buildRegExpTestProbe } from "../../../runtime/wasmgc/values/regexp-test-probe.js";
import { REGEXP_LINE_TERMINATOR_SOURCE } from "../../../shared/contracts/regexp-line-terminator.js";
import type { NativeStringNumberReservations } from "./native-string-number.js";

export interface NativeSourceObjectDependencies
  extends
    CollectionStorageDependencies,
    GeneratorStorageDependencies,
    IteratorStorageDependencies,
    ProxyDependencies,
    PromiseDependencies {
  readonly intrinsicSelectors: ReadonlySet<number>;
  /** The realm's Symbol carrier, and (#7934) its Symbol functions. */
  readonly symbols: NativeSymbolCarrierReservations;
  readonly realmSymbols: ReturnType<typeof reserveNativeRealmSymbols>;
  readonly flatten: NativeStringFlattenReservations;
  /** (#7697) The string-number scanner, whose power table `parseFloat` scales by. */
  readonly scanner: NativeStringNumberReservations;
  /** Standard three-argument Call for reviver(key, value, context), including the holder receiver. */
  readonly reviverCall?: FunctionReservation;
  readonly values: NativeValueReservations;
  readonly layouts: NativeObjectLayoutReservations;
  readonly storage: NativeObjectStorageReservations;
  readonly descriptors: NativeObjectDescriptorReservations;
  readonly kernel: NativeBuiltinFunctionReservations;
  readonly errors: NativeErrorReservations;
  /** (#7561) Where the realm holds a wrapper prototype: its wrappers. */
  readonly wrappers?: NativeRealmWrappers;
  /** (#7352) Where the realm holds the Array family: its array creation and define. */
  readonly arrays?: NativeRealmArrays;
  readonly date?: TypeReservation;
  /** (#7932) Where the realm holds the buffer family: the functions serving its contracts. */
  readonly buffers?: NativeRealmBuffers;
  /** (#7692) Where the program asks for them: the keys the realm left out of the built-in objects it holds. */
  readonly unheld?: UnheldKeys;
  readonly asciiMethodBag?: TypeReservation;
  /** (#7732) The realm's BigInt carriers, which its BigInt rows build and read. */
  readonly bigints: NativeBigIntReservations;
  readonly regexp?: ReturnType<typeof reserveNativeRealmRegExpResources>;
  readonly regexpMatch?: ReturnType<typeof reserveNativeRealmRegExpMatch>;
  /** The dynamic value owner supplies ToBoolean to descriptor conversion. */
  readonly toBoolean?: FunctionReservation;
  readonly falseBoolean?: GlobalReservation;
  readonly boxBoolean?: FunctionReservation;
}
const EXTERNREF = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;
const F64 = { kind: "f64" } as const;
const I64 = { kind: "i64" } as const;
const ANYREF = { kind: "anyref" } as const;
/** (#7732) The realm's BigInt carrier types. */
const bigIntCarriers = ({ type, wide, limbs }: NativeBigIntReservations): BigIntCarrierTypes => ({
  narrow: type.typeIndex,
  wide: wide.typeIndex,
  limbs: limbs.typeIndex,
});
const ROOT_KEYS = NATIVE_REALM_CATALOG.intrinsics
  .find((row) => row.id === OBJECT_PROTOTYPE_ID)!
  .properties.flatMap(({ key }) => (key.kind === "string" ? [key.value] : []));
function createOperands({ layouts, storage, kernel }: NativeSourceObjectDependencies): SourceObjectCreateOperands {
  return {
    objectTypeIdx: layouts.object.typeIndex,
    objectPrototype: kernel.functions.objectPrototype.handle,
    createWithPrototype: storage.createWithPrototype.handle,
  };
}
/** The externref of a realm string literal. */
function literalKey(tx: PhysicalModuleReservations, { kernel }: NativeSourceObjectDependencies) {
  const strings = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings;
  return (text: string): Instr[] => [...nativeStringLiteralInstrs(tx, strings, text), { op: "extern.convert_any" }];
}
/**
 * The held realm object `id`, once the realm is initialized: (#7574) the root, (#7561) a family's ordinary object, or a
 * built-in function object (the bootstrap's Function.prototype included) through its entry's getter.
 */
function heldObject(tx: PhysicalModuleReservations, kernel: NativeBuiltinFunctionReservations, id: string): Instr[] {
  if (id === OBJECT_PROTOTYPE_ID) return [{ op: "call", funcIdx: kernel.functions.objectPrototype.handle }];
  const d = nativeBuiltinFunctionOperands(tx, kernel);
  const object = d.objects.find((row) => row.id === id);
  return object
    ? readBuiltinRealmGlobal(d, object.global)
    : [{ op: "call", funcIdx: nativeBuiltinFunctionSingletonBinding(tx, kernel, id).getter.handle }];
}
/** (#7561) The wrapper methods `wrapper-data` answers, in `WRAPPER_DATA` order, and V8's wrong-receiver message. */
const WRAPPER_METHODS = ["valueOf", "toString"] as const;
const wrapperMethodMessage = (kind: string, method: string) =>
  kind + ".prototype." + method + " requires that 'this' be a " + kind;
/** (#7561) The realm's held wrapper kinds, with their representation (`SLOT`). */
function wrapperKinds({ values, kernel, wrappers }: NativeSourceObjectDependencies, tx: PhysicalModuleReservations) {
  const anyStrTypeIdx = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout.anyStrTypeIdx;
  return {
    ...realmWrapperRepresentation(values, anyStrTypeIdx),
    kinds: wrappers ? realmWrapperKinds(tx, wrappers) : [],
  };
}
/** (#7697) The parse bodies' string: param 0, which the IR has already converted (ToString). */
function parseNumberBindings(
  { kernel, flatten }: NativeSourceObjectDependencies,
  tx: PhysicalModuleReservations,
): ParseNumberBindings {
  const layout = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout;
  const flat = flattenStringParam(layout.anyStrTypeIdx, flatten.flatten.handle);
  return {
    nativeStrTypeIdx: layout.nativeStrTypeIdx,
    nativeStrDataTypeIdx: layout.nativeStrDataTypeIdx,
    flatString: () => flat,
  };
}
type Signature = { readonly params: readonly ValType[]; readonly results: readonly ValType[] };
/** (#7354 O1) Descriptor-reading adapters share one ToPropertyDescriptor function. */
interface RecordHelpers {
  readonly toPropertyDescriptor: FuncHandle;
}
type Helpers = RecordHelpers | undefined;
/** `own`: the row's own helpers (`OwnHelper`), in its order. */
type IntrinsicValue = { readonly selector: number; readonly value: readonly Instr[] };
type Body = (
  dependencies: NativeSourceObjectDependencies,
  tx: PhysicalModuleReservations,
  helpers: Helpers,
  own: readonly FuncHandle[],
) => SourceObjectDefinition & { readonly intrinsicValues?: readonly IntrinsicValue[] };
/**
 * A function one adapter calls, reserved with it (Date.UTC's days-from-civil, a formatter). `servedAs`: the row whose
 * function it is (String split's indexOf); where the realm serves that row, the adapter calls the row's function, and
 * no helper is reserved.
 */
interface OwnHelper {
  readonly name: string;
  readonly signature: Signature;
  readonly body: (
    dependencies: NativeSourceObjectDependencies,
    tx: PhysicalModuleReservations,
  ) => SourceObjectDefinition;
  readonly servedAs?: string;
}
/** An adapter's own helper as reserved: its function, and whether this pack fills it (not a served row's or a pack's). */
interface OwnReservation {
  readonly token: FunctionReservation;
  readonly filled: boolean;
}
/** (#7354 O1) The operands of the `Object` statics' bodies: the kernel's roles and the realm's layouts. */
function objectStaticOperands(
  dependencies: NativeSourceObjectDependencies,
  tx: PhysicalModuleReservations,
  d = nativeBuiltinFunctionOperands(tx, dependencies.kernel),
): ObjectStaticOperands {
  const { values, layouts, errors, kernel } = dependencies;
  const k = kernel.functions;
  const key = literalKey(tx, dependencies);
  return {
    objectTypeIdx: layouts.object.typeIndex,
    errorTypeIdx: errors.type.typeIndex,
    anyValueTypeIdx: values.types.anyValue.typeIndex,
    boxedBooleanTypeIdx: values.types.boxedBoolean.typeIndex,
    match: k.match.handle,
    has: k.has.handle,
    get: k.get.handle,
    defineData: k.defineData.handle,
    defineAccessor: k.defineAccessor.handle,
    ownKeys: k.ownKeys.handle,
    ownDescriptor: k.ownDescriptor.handle,
    newVector: d.newVector,
    push: d.push,
    vectorTypeIdx: d.vectorTypeIdx,
    vectorArrayTypeIdx: d.vectorArrayTypeIdx,
    undefinedValue: [{ op: "global.get", index: d.undefinedGlobal }, { op: "extern.convert_any" }],
    key,
    typeError: (message) => builtinTypeError(d, key(message)),
  };
}
function objectIntegrityOperands(dependencies: NativeSourceObjectDependencies, tx: PhysicalModuleReservations) {
  const { kernel } = dependencies;
  const d = nativeBuiltinFunctionOperands(tx, kernel);
  return {
    ...objectStaticOperands(dependencies, tx, d),
    sameValue: d.sameValue,
    partialReceivers: nativePartialOwnKeyReceivers(d, kernel, kernel.requests.partialOwnKeys),
  };
}
function sourceFunctionInit(
  dependencies: NativeSourceObjectDependencies,
  tx: PhysicalModuleReservations,
  methodBagType?: number,
) {
  const key = literalKey(tx, dependencies);
  const kernel = nativeBuiltinFunctionOperands(tx, dependencies.kernel);
  // (#8038) A realm that holds generator functions holds %GeneratorPrototype%.
  const generatorPrototype = kernel.objects.find(({ id }) => id === GENERATOR_PROTOTYPE_ID)?.global;
  return buildSourceFunctionInitDefinition({
    kernel,
    create: createOperands(dependencies),
    prototypeKey: key("prototype"),
    constructorKey: key("constructor"),
    callerKey: key(SLOPPY_FUNCTION_OWN_CALLER_KEY),
    ...(methodBagType !== undefined && { methodBagType }),
    ...(generatorPrototype !== undefined && { generatorPrototype }),
  });
}
const RECORD_SIGNATURES = {
  toPropertyDescriptor: { params: [EXTERNREF], results: [I32, EXTERNREF, EXTERNREF, EXTERNREF] },
} as const;
function arrayOperation(kind: "read" | "pop" | "push" | "index" | "field"): Row {
  const params = kind === "pop" ? [EXTERNREF] : [EXTERNREF, kind === "index" ? F64 : EXTERNREF];
  const body: Body = ({ kernel, arrays, storage }, tx) => {
    const miss: SourceObjectDefinition = { locals: [], body: [{ op: "ref.null.extern" }] };
    if (!arrays) return miss;
    const operands = nativeBuiltinFunctionOperands(tx, kernel);
    if (kind !== "push") return buildArrayTail(operands, arrays.indexKey.handle, { kind });
    return buildArrayTail(operands, arrays.indexKey.handle, {
      kind,
      arrayPrototype: nativeArrayPrototypeGlobal(operands.objects),
      objectPrototype: operands.objectPrototype,
      objGrowIdx: storage.grow.handle,
      objInsertIdx: storage.insert.handle,
    });
  };
  return { signature: { params, results: [EXTERNREF] }, body };
}

const MISSED_ARRAY_READ: SourceObjectDefinition = { locals: [], body: [{ op: "ref.null.extern" }] };

const backwardArrayScanRow: Row = {
  signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF, I32, EXTERNREF], results: [EXTERNREF] },
  own: [
    {
      name: "backward-scan-index",
      signature: { params: [EXTERNREF, F64], results: [EXTERNREF] },
      servedAs: "js.object.try-array-index-read",
      body: () => MISSED_ARRAY_READ,
    },
    {
      name: "backward-scan-field",
      signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
      servedAs: "js.object.try-element-field-read",
      body: () => MISSED_ARRAY_READ,
    },
  ],
  body: ({ kernel, arrays }, tx, _records, [indexRead, fieldRead]) => {
    if (!arrays || indexRead === undefined || fieldRead === undefined) return MISSED_ARRAY_READ;
    return buildArrayTail(nativeBuiltinFunctionOperands(tx, kernel), arrays.indexKey.handle, {
      kind: "scan",
      indexRead,
      fieldRead,
    });
  },
};

function asciiCursorBody(
  kind: "methods" | "switch" | "word" | "word-entry" | "dispatch" | "terminator" | "trivia" | "lookahead" | "radix",
): Body {
  return (dependencies, tx) => {
    const { kernel, flatten, asciiMethodBag, toBoolean } = dependencies;
    const source = nativeBuiltinFunctionOperands(tx, kernel);
    const stringPrototype = source.objects.find(({ id }) => id === "%String.prototype%");
    const id = realmMethodId("String.prototype", "charCodeAt");
    const methodBag = asciiMethodBag && tx.physicalIndex(asciiMethodBag);
    const mode = (() => {
      if (kind === "switch") return { kind: "switch" } as const;
      if (kind === "terminator") return { kind: "terminator" } as const;
      if (kind === "lookahead") return { kind: "lookahead" } as const;
      if (kind === "radix")
        return { kind: "radix", undefinedGlobal: tx.physicalIndex(dependencies.values.globals.undefined) } as const;
      if (methodBag === undefined) return;
      if (kind === "methods") return { kind, methodBag } as const;
      if (kind === "dispatch")
        return (
          toBoolean && {
            kind: "dispatch" as const,
            methodBag,
            toBoolean: toBoolean.handle,
            boxedBoolean: dependencies.values.types.boxedBoolean.typeIndex,
            falseGlobal: dependencies.falseBoolean && tx.physicalIndex(dependencies.falseBoolean),
            undefinedGlobal: tx.physicalIndex(dependencies.values.globals.undefined),
          }
        );
      const word = kind === "word" || kind === "word-entry";
      const name = word ? "slice" : "indexOf";
      const method = realmMethodId("String.prototype", name);
      if (!kernel.entries.some((entry) => entry.id === method)) return;
      const getter = nativeBuiltinFunctionSingletonBinding(tx, kernel, method).getter.handle;
      const key = literalKey(tx, dependencies)(name);
      if (kind === "word-entry") {
        const { falseBoolean, boxBoolean } = dependencies;
        const falseValue: Instr[] | undefined = falseBoolean
          ? [{ op: "global.get", index: tx.physicalIndex(falseBoolean) }]
          : boxBoolean && [
              { op: "i32.const", value: 0 },
              { op: "call", funcIdx: boxBoolean.handle },
              { op: "any.convert_extern" },
            ];
        if (falseValue) return { kind, methodBag, slice: getter, sliceKey: key, falseValue } as const;
        return;
      }
      return kind === "word"
        ? { kind, methodBag, slice: getter, sliceKey: key }
        : {
            kind,
            methodBag,
            boxedBoolean: dependencies.values.types.boxedBoolean.typeIndex,
            indexOf: getter,
            indexOfKey: key,
          };
    })();
    if (!mode || !stringPrototype || !kernel.entries.some((entry) => entry.id === id))
      return {
        locals: [],
        body: [
          kind === "word" || kind === "word-entry"
            ? { op: "ref.null.extern" }
            : kind === "radix"
              ? { op: "f64.const", value: -1 }
              : { op: "i32.const", value: kind === "dispatch" || kind === "lookahead" ? -1 : 0 },
        ],
      };
    const requiredMethods =
      mode.kind === "word" || mode.kind === "word-entry"
        ? ["charCodeAt", "slice"]
        : mode.kind === "trivia"
          ? ["charCodeAt", "indexOf"]
          : ["charCodeAt"];
    const guardedStringMethods =
      stringPrototype.guarded === true &&
      requiredMethods.every((name) =>
        stringPrototype.properties.some(
          ({ key, value }) =>
            key === name && value.kind === "intrinsic" && value.id === realmMethodId("String.prototype", name),
        ),
      );
    const operands = {
      kernel: source,
      guardedStringMethods,
      strings: flatten.stringPack.layout,
      stringPrototype: stringPrototype.global,
      charCodeAt: nativeBuiltinFunctionSingletonBindings(tx, kernel)(id).getter.handle,
      charCodeAtKey: literalKey(tx, dependencies)("charCodeAt"),
      flatten: flatten.flatten.handle,
    };
    return mode.kind === "lookahead"
      ? buildScannerLookaheadDefinition(operands)
      : buildAdvanceAsciiPrefixDefinition(operands, mode);
  };
}

/**
 * An adapter (the contract signature it reserves, its body over the realm's packs and the helpers it calls) or a
 * bound realm function.
 */
type Row =
  | {
      readonly signature: Signature;
      readonly body: Body;
      /** The body calls ToPropertyDescriptor (`RecordHelpers`). */
      readonly readsDescriptors?: true;
      /** The realm string literals the body reads beyond the catalog's (`native-realm-literals.ts`). */
      readonly literals?: readonly string[];
      readonly own?: readonly OwnHelper[];
    }
  | {
      readonly binds: (dependencies: NativeSourceObjectDependencies) => FunctionReservation;
      /** (#7350 B3e) The realm string literals the bound function reads beyond the catalog's (an error's name). */
      readonly literals?: readonly string[];
    };
/** The realm string literals RegExpBuiltinExec reads: the `lastIndex` key and its errors' messages and name. */
const REGEXP_MATCH_LITERALS = [
  "lastIndex",
  "Cannot assign to read only property 'lastIndex'",
  "RegExp exceeded the native step budget",
  "RangeError",
];
/** (#7574, #7710) The row of an own-key list `contract`, a fresh realm array of the object's keys. */
const ownKeyListRow = (contract: OwnKeyListContract): Row => ({
  signature: { params: [EXTERNREF], results: [EXTERNREF] },
  body: ({ kernel, arrays }, tx) => nativeRealmOwnKeyListDefinition(tx, kernel, arrays, contract),
});
/** (#8056) startsWith's and endsWith's comparison at a clamped position, one body per anchor. */
const stringAffixRow = (affix: StringAffix): Row => ({
  signature: { params: [EXTERNREF, EXTERNREF, I32], results: [I32] },
  body: ({ kernel, flatten }, tx) =>
    buildStringAffixDefinition(
      nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout,
      flatten.flatten.handle,
      affix,
    ),
});
/** Adapt the realm's external carrier to the Unicode mapper's native string reference. */
const stringCaseRow: Row = {
  signature: { params: [EXTERNREF], results: [EXTERNREF] },
  body: ({ kernel }, tx, _helpers, [fn]) => ({
    locals: [],
    body: [
      { op: "local.get", index: 0 },
      { op: "any.convert_extern" },
      {
        op: "ref.cast",
        typeIdx: nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout.anyStrTypeIdx,
      },
      { op: "call", funcIdx: fn! },
      { op: "extern.convert_any" },
    ],
  }),
};
/** String.prototype.indexOf's adapter, which String split calls too. */
const STRING_INDEX_OF = {
  signature: { params: [EXTERNREF, EXTERNREF, I32], results: [I32] },
  body: ({ kernel, flatten }, tx) => {
    const layout = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout;
    return buildStringIndexOfDefinition(layout, flatten.flatten.handle, layout.anyStrTypeIdx);
  },
} as const satisfies Pick<OwnHelper, "signature" | "body">;
/** (#7932) Only a realm that holds the buffer family serves its contracts. */
const BUFFER_ROWS = Object.fromEntries(
  BUFFER_FAMILY_CONTRACTS.map((name) => [name, { binds: ({ buffers }) => buffers!.contracts[name]! } satisfies Row]),
) as Record<BufferFamilyContract, Extract<Row, { binds: unknown }>>;
/** The contracts the realm serves. A new realm-served contract is one row. */
function freshRecordRow(initializer: FreshRecordInitializer): Extract<Row, { body: Body }> {
  return {
    signature: {
      params: [EXTERNREF, ...Array.from({ length: FRESH_RECORD_OPERANDS }, () => EXTERNREF), I32],
      results: [I32],
    },
    body: ({ kernel, layouts, descriptors }, tx) =>
      buildFreshOrdinaryRecordDefinition(
        {
          objectType: layouts.object.typeIndex,
          mapType: layouts.propMap.typeIndex,
          entryType: layouts.propEntry.typeIndex,
          findOwn: nativeBuiltinFunctionOperands(tx, kernel).findOrdinary,
          stringWrapperType: nativeDescriptorStringWrapperType(tx, descriptors),
        },
        initializer,
      ),
  };
}

const ROWS = {
  "js.object.create-regexp": {
    binds: ({ regexp }) => regexp?.create ?? fail("missing RegExp storage"),
    literals: ["lastIndex"],
  },
  // (#8056) Serving the brand test reserves the RegExp storage, whose `create` writes `lastIndex`: a program that holds
  // the family only through RegExp.prototype or the constructor creates no RegExp, but the storage still needs the key.
  "js.object.is-regexp": {
    binds: ({ regexp }) => regexp?.isRegExp ?? fail("missing RegExp storage"),
    literals: ["lastIndex"],
  },
  // (#7699) The flags, the run-time compile and its SyntaxError, then the object `create-regexp` builds.
  "js.object.construct-regexp": {
    binds: ({ regexp }) => regexp?.construct ?? fail("missing RegExp construction"),
    literals: ["lastIndex", "SyntaxError", "Invalid regular expression"],
  },
  "js.object.can-skip-literal-regexp-replace": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF], results: [I32] },
    own: [{ name: "literal-replace-index-of", ...STRING_INDEX_OF, servedAs: "js.object.string-index-of" }],
    body: ({ kernel, flatten }, tx, _records, [indexOf]) => {
      const operands = nativeBuiltinFunctionOperands(tx, kernel);
      const replace = realmMethodId("String.prototype", "replace");
      const prototype = operands.objects.find(({ id, guarded }) => id === REGEXP_PROTOTYPE_ID && guarded);
      const exec = prototype?.properties.some(
        (property) =>
          property.key === "exec" && property.value.kind === "intrinsic" && property.value.id === REGEXP_EXEC_ID,
      );
      if (!prototype || !exec || !kernel.entries.some(({ id }) => id === replace) || indexOf === undefined)
        return { locals: [], body: [{ op: "i32.const", value: 0 }] };
      return buildRegExpLiteralReplaceProbe(
        operands,
        flatten.stringPack.layout.anyStrTypeIdx,
        prototype.global,
        tx.physicalIndex(nativeBuiltinFunctionSingletonBinding(tx, kernel, replace).singleton),
        indexOf,
      );
    },
  },
  "js.object.try-regexp-test": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [I32] },
    literals: REGEXP_MATCH_LITERALS,
    body: (deps, tx) => {
      const { kernel, regexp, regexpMatch, flatten } = deps;
      const operands = nativeBuiltinFunctionOperands(tx, kernel);
      const prototype = operands.objects.find(({ id, guarded }) => id === REGEXP_PROTOTYPE_ID && guarded);
      const holds = (key: string, id: string) =>
        prototype?.properties.some(
          (property) => property.key === key && property.value.kind === "intrinsic" && property.value.id === id,
        );
      if (
        !regexp ||
        !regexpMatch?.match ||
        !prototype ||
        !holds("test", REGEXP_TEST_ID) ||
        !holds("exec", REGEXP_EXEC_ID)
      )
        return { locals: [], body: [{ op: "i32.const", value: -1 }] };
      return buildRegExpTestProbe({
        state: operands.state,
        objectTypeIdx: operands.objectTypeIdx,
        entryTypeIdx: operands.entryTypeIdx,
        regexpType: regexp.carrier.typeIndex,
        stringType: flatten.stringPack.layout.anyStrTypeIdx,
        regexpPrototype: prototype.global,
        findOrdinary: operands.findOrdinary,
        match: regexpMatch.match.handle,
        indexed: regexpMatch.indexed,
        lastIndex: literalKey(tx, deps)("lastIndex"),
      });
    },
  },
  "js.object.try-regexp-line-terminator-range": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF], results: [I32] },
    literals: ["exec", "slice", "lastIndex", REGEXP_LINE_TERMINATOR_SOURCE],
    body: (deps, tx) => {
      const { kernel, flatten, regexp } = deps;
      const operands = nativeBuiltinFunctionOperands(tx, kernel);
      const slice = realmMethodId("String.prototype", "slice");
      const stringPrototype = operands.objects.find(({ id }) => id === "%String.prototype%");
      const regexpPrototype = operands.objects.find(({ id }) => id === REGEXP_PROTOTYPE_ID);
      const ids = new Set(kernel.entries.map(({ id }) => id));
      if (
        !regexp ||
        !stringPrototype ||
        !regexpPrototype ||
        !ids.has(slice) ||
        !ids.has(REGEXP_TEST_ID) ||
        !ids.has(REGEXP_EXEC_ID)
      )
        return { locals: [], body: [{ op: "i32.const", value: -1 }] };
      const key = literalKey(tx, deps);
      const singleton = (id: string) =>
        tx.physicalIndex(nativeBuiltinFunctionSingletonBinding(tx, kernel, id).singleton);
      return buildRegExpLineTerminatorRange({
        kernel: operands,
        strings: flatten.stringPack.layout,
        flatten: flatten.flatten.handle,
        object: regexp.carrier.typeIndex,
        matcher: regexp.matcher.typeIndex,
        matcherField: REALM_REGEXP_MATCHER_FIELD,
        lastIndex: key("lastIndex"),
        source: key(REGEXP_LINE_TERMINATOR_SOURCE),
        test: singleton(REGEXP_TEST_ID),
        exec: { prototype: regexpPrototype.global, key: key("exec"), singleton: singleton(REGEXP_EXEC_ID) },
        slice: { prototype: stringPrototype.global, key: key("slice"), singleton: singleton(slice) },
      });
    },
  },
  "js.object.regexp-match": {
    binds: ({ regexpMatch }) => regexpMatch?.match ?? fail("missing RegExp VM"),
    literals: REGEXP_MATCH_LITERALS,
  },
  // (#7715) The match Array's own keys beyond its indices.
  "js.object.regexp-exec": {
    binds: ({ regexpMatch }) => regexpMatch?.exec ?? fail("missing RegExp VM"),
    literals: [...REGEXP_MATCH_LITERALS, "index", "input", "groups"],
  },
  "js.object.regexp-split": {
    binds: ({ regexpMatch }) => regexpMatch?.split ?? fail("missing RegExp split VM"),
    literals: REGEXP_MATCH_LITERALS,
  },
  "js.object.regexp-global": {
    binds: ({ regexpMatch }) => regexpMatch?.global ?? fail("missing RegExp VM"),
  },
  "js.object.regexp-replace": {
    binds: ({ regexpMatch }) => regexpMatch?.replace ?? fail("missing RegExp VM"),
    literals: REGEXP_MATCH_LITERALS,
  },
  "js.object.date-utc": {
    signature: { params: DATE_UTC_DEFAULTS.map(() => F64), results: [F64] },
    own: [
      {
        name: "days-from-civil",
        signature: { params: [I64, I64, I64], results: [I64] },
        body: (): SourceObjectDefinition => buildDateDaysFromCivil(),
      },
    ],
    body: (_dependencies, _tx, _helpers, [daysFromCivil]): SourceObjectDefinition => buildDateUTC(daysFromCivil!),
  },
  "js.object.date-component": {
    signature: { params: [F64, I32], results: [F64] },
    own: [
      {
        name: "civil-from-days",
        signature: { params: [I64], results: [I64] },
        body: (): SourceObjectDefinition => buildDateCivilFromDays(),
      },
    ],
    body: (_dependencies, _tx, _helpers, [civilFromDays]): SourceObjectDefinition => buildDateComponent(civilFromDays!),
  },
  // (#7732) The BigInt family's rows over the realm's carriers (`bigint-realm-bodies.ts`).
  "js.object.bigint-from-string": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel, flatten, bigints }, tx) =>
      buildBigIntFromStringDefinition(
        nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout,
        flatten.flatten.handle,
        bigIntCarriers(bigints),
      ),
  },
  "js.object.is-bigint": { binds: ({ bigints }) => bigints.isBigInt },
  "js.object.bigint-from-number": {
    signature: { params: [F64], results: [EXTERNREF] },
    body: ({ bigints }) => buildBigIntFromNumberDefinition(bigIntCarriers(bigints)),
  },
  "js.object.bigint-to-string": {
    signature: { params: [EXTERNREF, F64], results: [EXTERNREF] },
    own: [
      {
        name: "bigint-format-narrow",
        signature: { params: [I64, I32], results: [EXTERNREF] },
        body: ({ kernel }, tx) =>
          buildI64ToStringRadixDefinition(nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout),
      },
      {
        name: "bigint-format-wide",
        signature: { params: [ANYREF, I32], results: [EXTERNREF] },
        body: ({ kernel, bigints }, tx) =>
          buildWideBigIntToStringRadixDefinition(
            nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout,
            bigIntCarriers(bigints),
          ),
      },
    ],
    body: ({ bigints }, _tx, _helpers, [narrow, wide]) =>
      buildBigIntToStringDefinition(bigIntCarriers(bigints), { narrow: narrow!, wide: wide! }),
  },
  "js.object.create-date": {
    signature: { params: [F64], results: [EXTERNREF] },
    body: ({ kernel, layouts, date }, tx) => {
      const d = nativeBuiltinFunctionOperands(tx, kernel);
      const prototype = d.objects.find(({ id }) => id === DATE_PROTOTYPE_ID);
      if (!date || !prototype) fail("missing Date storage or prototype");
      return {
        locals: [],
        body: createRealmDate(
          tx.physicalIndex(date),
          layouts.object.typeIndex,
          layouts.propMap.typeIndex,
          prototype.global,
          d.initializer,
        ),
      };
    },
  },
  "js.object.date-time": {
    signature: { params: [EXTERNREF], results: [F64] },
    body: ({ date }, tx) => {
      if (!date) fail("missing Date storage");
      return readRealmDateTime(tx.physicalIndex(date));
    },
  },
  "js.object.set-date-time": {
    signature: { params: [EXTERNREF, F64], results: [F64] },
    body: ({ date }, tx) => {
      if (!date) fail("missing Date storage");
      return writeRealmDateTime(tx.physicalIndex(date));
    },
  },
  ...COLLECTION_STORAGE_ROWS,
  ...GENERATOR_STORAGE_ROWS,
  ...ITERATOR_STORAGE_ROWS,
  ...PROXY_ROWS,
  ...PROMISE_ROWS,
  "js.object.try-ascii-token-region": {
    signature: {
      params: [
        ...Array.from({ length: ASCII_TOKEN_REGION_BITMAP }, () => EXTERNREF),
        ...Array.from({ length: ASCII_TOKEN_REGION_PARAMETERS - ASCII_TOKEN_REGION_BITMAP }, () => I32),
      ],
      results: [I32],
    },
    literals: ["charCodeAt"],
    body: asciiCursorBody("dispatch"),
  },
  "js.object.scan-ascii-terminator": {
    signature: {
      params: [EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, I32, I32, I32, I32],
      results: [I32],
    },
    literals: ["charCodeAt"],
    body: asciiCursorBody("terminator"),
  },
  "js.object.advance-ascii-prefix": {
    signature: {
      params: [
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        I32,
        I32,
        I32,
        I32,
        I32,
        I32,
        I32,
        I32,
      ],
      results: [I32],
    },
    literals: ["charCodeAt"],
    body: asciiCursorBody("methods"),
  },
  "js.object.ascii-switch-exit": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF, I32, I32, I32, I32, I32, I32, I32, I32], results: [I32] },
    literals: ["charCodeAt"],
    body: asciiCursorBody("switch"),
  },
  "js.object.scan-proven-trivia": {
    signature: {
      params: [
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        I32,
        I32,
        I32,
        I32,
        I32,
        I32,
        I32,
        I32,
      ],
      results: [I32],
    },
    literals: ["charCodeAt", "indexOf"],
    body: asciiCursorBody("trivia"),
  },
  "js.object.scan-ascii-word": {
    signature: {
      params: [
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        I32,
        I32,
        I32,
        I32,
        I32,
        I32,
        I32,
        I32,
      ],
      results: [EXTERNREF],
    },
    literals: ["charCodeAt", "slice"],
    body: asciiCursorBody("word"),
  },
  "js.object.try-ascii-radix-reduction": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, I32], results: [F64] },
    literals: ["charCodeAt"],
    body: asciiCursorBody("radix"),
  },
  "js.object.try-scanner-lookahead": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF, I32, I32], results: [I32] },
    literals: ["charCodeAt"],
    body: asciiCursorBody("lookahead"),
  },
  "js.object.try-ascii-word-entry": {
    signature: {
      params: [
        ...Array.from({ length: ASCII_WORD_ENTRY_BITMAP }, () => EXTERNREF),
        ...Array.from({ length: ASCII_WORD_ENTRY_PARAMETERS - ASCII_WORD_ENTRY_BITMAP }, () => I32),
      ],
      results: [EXTERNREF],
    },
    literals: ["charCodeAt", "slice"],
    body: asciiCursorBody("word-entry"),
  },
  "js.object.string-char-code-at": {
    signature: { params: [EXTERNREF, I32], results: [F64] },
    body: ({ kernel, flatten }, tx) =>
      buildStringCharCodeAtDefinition(
        nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout,
        flatten.flatten.handle,
        true,
      ),
  },
  "js.object.string-index-of": STRING_INDEX_OF,
  "js.object.string-split": {
    signature: { params: [EXTERNREF, EXTERNREF, F64], results: [EXTERNREF] },
    own: [{ name: "split-index-of", ...STRING_INDEX_OF, servedAs: "js.object.string-index-of" }],
    body: ({ kernel, flatten, arrays, descriptors }, tx, _records, [indexOf]) => {
      if (!arrays?.indexKey || indexOf === undefined) fail("missing String split operands");
      return buildStringSplitDefinition(
        {
          strings: nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout,
          flatten: flatten.flatten.handle,
          createArray: arrays.create.handle,
          indexKey: arrays.indexKey.handle,
          defineData: descriptors.defineData.handle,
        },
        { indexOf },
      );
    },
  },
  "js.object.string-last-index-of": {
    signature: { params: [EXTERNREF, EXTERNREF, I32], results: [I32] },
    body: ({ kernel, flatten }, tx) => {
      const layout = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout;
      return buildStringLastIndexOfDefinition(layout, flatten.flatten.handle, layout.anyStrTypeIdx);
    },
  },
  "js.object.string-substring": {
    signature: { params: [EXTERNREF, I32, I32], results: [EXTERNREF] },
    body: ({ kernel, flatten }, tx) => {
      const layout = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout;
      return buildStringSubstringDefinition(layout, flatten.flatten.handle, layout.anyStrTypeIdx);
    },
  },
  "js.object.string-starts-with": stringAffixRow("start"),
  "js.object.string-ends-with": stringAffixRow("end"),
  "js.object.string-repeat": {
    signature: { params: [EXTERNREF, I32], results: [EXTERNREF] },
    body: ({ kernel, flatten }, tx) =>
      buildStringRepeatDefinition(
        nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout,
        flatten.flatten.handle,
      ),
  },
  "js.object.string-primitive-index": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel, flatten }, tx) => {
      const { anyStrTypeIdx, nativeStrTypeIdx, nativeStrDataTypeIdx } = nativeBuiltinFunctionRequestDependencies(
        tx,
        kernel.requests,
      ).strings.layout;
      const { undefinedGlobal } = nativeBuiltinFunctionOperands(tx, kernel);
      return buildStringPrimitiveIndexDefinition(
        {
          anyStrTypeIdx,
          nativeStrTypeIdx,
          nativeStrDataTypeIdx,
          flattenIdx: flatten.flatten.handle,
          indexIdx: kernel.functions.arrayIndex.handle,
        },
        [{ op: "global.get", index: undefinedGlobal }, { op: "extern.convert_any" }],
      );
    },
  },
  "js.object.string-to-upper": stringCaseRow,
  "js.object.string-to-lower": stringCaseRow,
  "js.object.string-trim": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel, flatten }, tx) =>
      buildStringTrimDefinition(
        nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout,
        flatten.flatten.handle,
      ),
  },
  "js.object.json-parse": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
    literals: [...Object.values(JSON_PARSE_ERRORS), "", "source"],
    // Its one helper is the parser pack's entry (`reserveJsonParser`), bound at reservation.
    body: (_dependencies, _tx, _helpers, [parser]): SourceObjectDefinition => ({
      locals: [],
      body: [
        { op: "local.get", index: 0 },
        { op: "local.get", index: 1 },
        { op: "call", funcIdx: parser! },
      ],
    }),
  },
  "js.object.parse-int": {
    signature: { params: [EXTERNREF, F64], results: [F64] },
    body: (dependencies, tx) => buildParseIntDefinition(parseNumberBindings(dependencies, tx)),
  },
  "js.object.parse-float": {
    signature: { params: [EXTERNREF], results: [F64] },
    body: (dependencies, tx) => {
      const { powerArray, powerGlobal } = dependencies.scanner;
      return buildParseFloatDefinition({
        ...parseNumberBindings(dependencies, tx),
        powerResources: { arrayTypeIndex: powerArray.typeIndex, globalIndex: tx.physicalIndex(powerGlobal) },
      });
    },
  },
  "js.object.bind-argument": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel, layouts }, tx) =>
      bindArgumentDefinition(
        layouts.object.typeIndex,
        layouts.propEntry.typeIndex,
        nativeBuiltinFunctionOperands(tx, kernel).findOrdinary,
      ),
  },
  "js.object.read-parameter": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: ({ layouts }) => argumentCellAccessDefinition(layouts.propEntry.typeIndex, false),
  },
  "js.object.write-parameter": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [] },
    body: ({ layouts }) => argumentCellAccessDefinition(layouts.propEntry.typeIndex, true),
  },
  "js.object.create-arguments": {
    signature: { params: [EXTERNREF, EXTERNREF, I32], results: [EXTERNREF] },
    literals: ["callee"],
    body: (dependencies, tx) => {
      const { kernel, symbols } = dependencies;
      const indexKey = dependencies.arrays?.indexKey;
      if (!indexKey) fail("arguments object requires native index keys");
      const d = nativeBuiltinFunctionOperands(tx, kernel);
      const binding = nativeBuiltinFunctionSingletonBindings(tx, kernel);
      return buildArgumentsObjectDefinition({
        ...d,
        ...createOperands(dependencies),
        defineData: d.defineDataBody,
        defineAccessor: d.defineAccessorBody,
        indexKey: indexKey.handle,
        symbol: symbols.functions.box.handle,
        throwTypeError: binding("%ThrowTypeError%").getter.handle,
        arrayValues: binding(realmMethodId("Array.prototype", "values")).getter.handle,
        calleeKey: literalKey(tx, dependencies)("callee"),
      });
    },
  },
  "js.object.create-default": {
    signature: { params: [], results: [EXTERNREF] },
    body: (dependencies) => buildSourceObjectCreateDefinition(createOperands(dependencies)),
  },
  "js.object.create-with-prototype": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: (dependencies) => buildSourceObjectCreateWithPrototypeDefinition(createOperands(dependencies)),
  },
  "js.object.set-prototype-link": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [] },
    body: (dependencies) => buildSourceObjectSetPrototypeLinkDefinition(createOperands(dependencies)),
  },
  "js.object.create-null": { binds: ({ storage }) => storage.createNull },
  "js.object.define-data": { binds: ({ descriptors }) => descriptors.defineData },
  "js.object.define-accessor": { binds: ({ descriptors }) => descriptors.defineAccessor },
  "js.object.create-type-error": { binds: ({ errors }) => errors.newTypeError },
  // (#7350 B3e) Reserved by the substrate exactly where the program calls this contract (`native-realm.ts`).
  "js.object.create-range-error": { binds: ({ errors }) => errors.raised.RangeError!, literals: ["RangeError"] },
  // (#7934) The Symbol family: the carrier's interning function and the realm's own (`native-realm-symbols.ts`).
  "js.object.well-known-symbol": { binds: ({ symbols }) => symbols.functions.box },
  "js.object.is-symbol": { binds: ({ realmSymbols }) => realmSymbols.isSymbol ?? fail("missing Symbol test") },
  "js.object.symbol-create": { binds: ({ realmSymbols }) => realmSymbols.create ?? fail("missing Symbol creation") },
  "js.object.symbol-description": {
    binds: ({ realmSymbols }) => realmSymbols.description ?? fail("missing Symbol description"),
    literals: WELL_KNOWN_SYMBOL_DESCRIPTIONS,
  },
  "js.object.get": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel }, tx) => buildBuiltinFunctionGet(nativeBuiltinFunctionOperands(tx, kernel), "value"),
  },
  "js.object.set": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF], results: [I32] },
    body: ({ kernel, arrays, descriptors }, tx) =>
      buildSourceObjectSetDefinition(
        nativeBuiltinFunctionOperands(tx, kernel),
        arrays?.define.handle,
        nativeDescriptorStringWrapperType(tx, descriptors),
      ),
  },
  [SHARED_RECORD_INITIALIZER]: freshRecordRow(SHARED_RECORD_INITIALIZER),
  [DISTINCT_RECORD_INITIALIZER]: freshRecordRow(DISTINCT_RECORD_INITIALIZER),
  "js.object.has": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [I32] },
    body: ({ kernel }) => buildSourceObjectHasDefinition({ has: kernel.functions.has.handle }),
  },
  "js.object.has-resolved": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [I32] },
    body: ({ kernel }) => buildSourceObjectHasDefinition({ has: kernel.functions.has.handle, requireResolved: true }),
  },
  "js.object.global-binding-object": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel }, tx) => {
      const object = kernel.objects.find(({ id }) => id === GLOBAL_OBJECT_ID);
      if (!object) fail("global binding requires a held global object");
      return {
        locals: [],
        body: readBuiltinRealmGlobal(nativeBuiltinFunctionOperands(tx, kernel), tx.physicalIndex(object.global)),
      };
    },
  },
  "js.object.computed-known": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [I32] },
    literals: ROOT_KEYS,
    body: (dependencies, tx) =>
      buildComputedPropertyKnown(
        nativeBuiltinFunctionOperands(tx, dependencies.kernel),
        dependencies.kernel.functions.has.handle,
        ROOT_KEYS.map(literalKey(tx, dependencies)),
      ),
  },
  "js.object.has-brand": {
    signature: { params: [EXTERNREF, I32], results: [I32] },
    body: ({ layouts }) => buildHasBrandDefinition({ objectTypeIdx: layouts.object.typeIndex }),
  },
  "js.object.is-ordinary-carrier": {
    signature: { params: [EXTERNREF], results: [I32] },
    body: ({ layouts }) => ({
      locals: [],
      body: [
        { op: "local.get", index: 0 },
        { op: "any.convert_extern" },
        { op: "ref.test", typeIdx: layouts.object.typeIndex },
      ],
    }),
  },
  // (#7352) Only a realm that holds the Array family creates arrays, and only it serves the contract.
  "js.object.create-array": { binds: ({ arrays }) => arrays!.create },
  ...BUFFER_ROWS,
  // (#7354 G1) Only a realm that holds the Error family has its error creation, and only it serves the contract.
  "js.object.create-error": { binds: ({ kernel }) => kernel.errorCreate! },
  "js.object.error-to-string": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    literals: [": "],
    body: (dependencies, tx) => {
      const d = nativeBuiltinFunctionOperands(tx, dependencies.kernel);
      const strings = nativeBuiltinFunctionRequestDependencies(tx, dependencies.kernel.requests).strings.layout;
      return buildErrorToStringDefinition({
        get: dependencies.kernel.functions.get.handle,
        undefinedGlobal: d.undefinedGlobal,
        anyValueTypeIdx: dependencies.values.types.anyValue.typeIndex,
        anyStrTypeIdx: strings.anyStrTypeIdx,
        consStrTypeIdx: strings.consStrTypeIdx,
        text: literalKey(tx, dependencies),
      });
    },
  },
  "js.object.init-function": {
    signature: { params: [EXTERNREF, EXTERNREF, F64, I32, I32], results: [] },
    body: (dependencies, tx) => sourceFunctionInit(dependencies, tx),
  },
  "js.object.init-ascii-method": {
    signature: { params: [EXTERNREF, EXTERNREF, F64, I32, I32, EXTERNREF], results: [] },
    body: (dependencies, tx) => {
      if (!dependencies.asciiMethodBag) fail("missing ASCII method authorization bag");
      return sourceFunctionInit(dependencies, tx, tx.physicalIndex(dependencies.asciiMethodBag));
    },
  },
  "js.object.link-constructor-heritage": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [] },
    body: ({ kernel }, tx) => {
      const operands = nativeBuiltinFunctionOperands(tx, kernel);
      if (operands.derivedConstructorBag === undefined) fail("missing derived constructor bag");
      return buildLinkConstructorHeritageDefinition(operands, operands.derivedConstructorBag);
    },
  },
  "js.object.has-source-closure-layout": {
    signature: { params: [EXTERNREF], results: [I32] },
    body: ({ kernel }, tx) => ({
      locals: [],
      body: [{ op: "local.get", index: 0 }, ...hasSourceClosureLayout(nativeBuiltinFunctionOperands(tx, kernel))],
    }),
  },
  "js.object.is-constructor": {
    signature: { params: [EXTERNREF], results: [I32] },
    body: ({ kernel }, tx) => buildSourceFunctionIsConstructorDefinition(nativeBuiltinFunctionOperands(tx, kernel)),
  },
  "js.object.same-value": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [I32] },
    body: ({ kernel }, tx) => ({
      locals: [],
      body: [
        { op: "local.get", index: 0 },
        { op: "local.get", index: 1 },
        { op: "call", funcIdx: nativeBuiltinFunctionOperands(tx, kernel).sameValue },
      ],
    }),
  },
  "js.object.inherits": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [I32] },
    body: ({ kernel }, tx) => buildSourceObjectInheritsDefinition(nativeBuiltinFunctionOperands(tx, kernel)),
  },
  "js.object.get-prototype-of": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel }, tx) => buildSourceObjectGetPrototypeOfDefinition(nativeBuiltinFunctionOperands(tx, kernel)),
  },
  "js.object.try-array-push-one": arrayOperation("push"),
  "js.object.try-array-pop": arrayOperation("pop"),
  "js.object.try-array-tail-read": arrayOperation("read"),
  "js.object.try-array-backward-mask-scan": backwardArrayScanRow,
  "js.object.try-scope-scan-guard": {
    signature: {
      params: [
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        I32,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        I32,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
      ],
      results: [I32],
    },
    body: () => ({ locals: [], body: [{ op: "i32.const", value: 0 }] }),
  },
  "js.object.try-array-index-read": arrayOperation("index"),
  "js.object.try-element-field-read": arrayOperation("field"),
  "js.object.try-read-string-prototype-data": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel, flatten }, tx) => {
      const operands = nativeBuiltinFunctionOperands(tx, kernel);
      const prototype = operands.objects.find(({ id }) => id === "%String.prototype%");
      return prototype
        ? buildStringPrototypeDataRead(operands, flatten.stringPack.layout.anyStrTypeIdx, prototype.global)
        : { locals: [], body: [{ op: "ref.null.extern" }] };
    },
  },
  "js.object.try-cursor-slice-advance": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF], results: [EXTERNREF] },
    literals: ["slice"],
    own: [
      {
        name: "cursor-primitive-string-method",
        signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
        servedAs: "js.object.try-read-string-prototype-data",
        body: () => ({ locals: [], body: [{ op: "ref.null.extern" }] }),
      },
      {
        name: "cursor-substring",
        signature: { params: [EXTERNREF, I32, I32], results: [EXTERNREF] },
        servedAs: "js.object.string-substring",
        body: () => ({ locals: [], body: [{ op: "ref.null.extern" }] }),
      },
    ],
    body: (dependencies, tx, _records, [probe, substring]) => {
      const { kernel, flatten } = dependencies;
      const id = realmMethodId("String.prototype", "slice");
      if (!kernel.entries.some((entry) => entry.id === id) || probe === undefined || substring === undefined)
        return { locals: [], body: [{ op: "ref.null.extern" }] };
      return buildCursorSliceAdvance(
        nativeBuiltinFunctionOperands(tx, kernel),
        flatten.stringPack.layout.anyStrTypeIdx,
        literalKey(tx, dependencies)("slice"),
        nativeBuiltinFunctionSingletonBinding(tx, kernel, id).getter.handle,
        probe,
        substring,
      );
    },
  },
  "js.object.try-read-function-prototype-data": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel }, tx) => buildSourceClosurePrototypeDataRead(nativeBuiltinFunctionOperands(tx, kernel)),
  },
  "js.object.try-read-own-data": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
    body: (dependencies, tx) => {
      const { kernel, unheld, flatten } = dependencies;
      if (!unheld) return { locals: [], body: [{ op: "ref.null.extern" }] };
      const literal = literalKey(tx, dependencies);
      const excluded = new Map<number, (readonly Instr[])[]>();
      for (const name of unheld.anyReceiver) {
        const keys = excluded.get(name.length) ?? [];
        keys.push(literal(name));
        excluded.set(name.length, keys);
      }
      return buildOrdinaryOwnDataRead(
        nativeBuiltinFunctionOperands(tx, kernel),
        flatten.stringPack.layout.anyStrTypeIdx,
        excluded,
      );
    },
  },
  "js.object.try-copy-own-data": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel }, tx) => buildOrdinaryDataGroup(nativeBuiltinFunctionOperands(tx, kernel), "copy"),
  },
  "js.object.try-copy-four-own-data": {
    signature: {
      params: [EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF],
      results: [I32],
    },
    body: ({ kernel }, tx) => buildOrdinaryFourCopies(nativeBuiltinFunctionOperands(tx, kernel)),
  },
  "js.object.try-replace-data-pair": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel }, tx) => buildOrdinaryDataGroup(nativeBuiltinFunctionOperands(tx, kernel), "replace"),
  },
  "js.object.key-path-unresolved": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF, I32], results: [I32] },
    body: ({ kernel }, tx) => buildSourceKeyPathUnresolved(nativeBuiltinFunctionOperands(tx, kernel)),
  },
  "js.object.descriptor-define": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF], results: [] },
    readsDescriptors: true,
    literals: DESCRIPTOR_RECORD_LITERALS,
    body: (dependencies, tx, helpers) =>
      buildDescriptorDefineDefinition(objectStaticOperands(dependencies, tx), helpers!.toPropertyDescriptor),
  },
  "js.object.descriptors-define": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [] },
    readsDescriptors: true,
    literals: DESCRIPTOR_RECORD_LITERALS,
    body: (dependencies, tx, helpers) =>
      buildDescriptorsDefineDefinition(objectStaticOperands(dependencies, tx), helpers!.toPropertyDescriptor),
  },
  "js.object.descriptor-fields": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [] },
    readsDescriptors: true,
    literals: DESCRIPTOR_RECORD_LITERALS,
    body: (dependencies, tx, helpers) =>
      buildDescriptorFieldsDefinition(
        objectStaticOperands(dependencies, tx),
        helpers!.toPropertyDescriptor,
        dependencies.descriptors.defineData.handle,
      ),
  },
  "js.object.call-getter": { binds: ({ kernel }) => kernel.functions.method0 },
  "js.object.is-extensible": { binds: ({ kernel }) => kernel.functions.isExtensible },
  "js.object.prevent-extensions": { binds: ({ kernel }) => kernel.functions.preventExtensions },
  "js.object.set-integrity": {
    signature: { params: [EXTERNREF, I32], results: [I32] },
    body: (dependencies, tx) =>
      buildSetIntegrityDefinition({
        ...objectIntegrityOperands(dependencies, tx),
        preventExtensions: dependencies.kernel.functions.preventExtensions.handle,
        defineAttributes: dependencies.kernel.functions.defineAttributes.handle,
      }),
  },
  "js.object.test-integrity": {
    signature: { params: [EXTERNREF, I32], results: [I32] },
    body: (dependencies, tx) =>
      buildTestIntegrityDefinition({
        ...objectIntegrityOperands(dependencies, tx),
        isExtensible: dependencies.kernel.functions.isExtensible.handle,
      }),
  },
  "js.object.own-descriptor": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
    literals: DESCRIPTOR_RECORD_LITERALS,
    body: (dependencies, tx) =>
      buildOwnDescriptorDefinition(
        objectStaticOperands(dependencies, tx),
        sourceObjectCreate(createOperands(dependencies)),
        dependencies.descriptors.defineData.handle,
      ),
  },
  "js.object.intrinsic": {
    signature: { params: [I32], results: [EXTERNREF] },
    body: ({ kernel, intrinsicSelectors }, tx) => {
      const d = nativeBuiltinFunctionOperands(tx, kernel);
      // (#7561, #7609) A held object (a prototype, the global object), (#7574) and the realm's root where the program
      // can obtain it. (#7557) Function.prototype, the bootstrap entry (named by its behavior, aliased by its id), is a
      // program value where the realm seeds it with a function value it holds (its `constructor`, `call`).
      const { root, intrinsics } = kernel.requests.requirements;
      const binding = nativeBuiltinFunctionSingletonBindings(tx, kernel);
      const value = (id: string): readonly Instr[] | undefined => {
        if (id === OBJECT_PROTOTYPE_ID && root)
          return [{ op: "call", funcIdx: kernel.functions.objectPrototype.handle }];
        // (#7557) Function.prototype is the bootstrap entry (named by its behavior, aliased by its id): a program
        // value where the realm seeds it with a function value it holds (its `constructor`, `call`).
        const held =
          id === FUNCTION_PROTOTYPE_ID
            ? intrinsics.some(
                (row) =>
                  row.behavior === "function-prototype" &&
                  row.properties?.some(({ value }) => value.kind === "intrinsic"),
              )
            : kernel.entries.some((entry) => entry.id === id);
        if (held) return [{ op: "call", funcIdx: binding(id).getter.handle }];
        const object = d.objects.find((row) => row.id === id);
        return object && readBuiltinRealmGlobal(d, object.global);
      };
      const intrinsicValues = NATIVE_VALUE_INTRINSICS.flatMap((id) => {
        const instrs = value(id);
        if (!instrs) return [];
        const identity = { selector: realmIntrinsicSelector(id), value: instrs };
        const aliases = [...intrinsicSelectors].filter(
          (selector) => selector !== identity.selector && NATIVE_INTRINSIC_SELECTORS[selector] === id,
        );
        return [identity, ...aliases.map((selector) => ({ selector, value: instrs }))];
      });
      return { ...buildSourceObjectIntrinsicDefinition({ values: intrinsicValues }), intrinsicValues };
    },
  },
  // (#7561) A program creates a wrapper only of a kind whose prototype the realm then holds.
  "js.object.create-wrapper": {
    signature: { params: [EXTERNREF, I32], results: [EXTERNREF] },
    body: (dependencies, tx) => {
      const d = nativeBuiltinFunctionOperands(tx, dependencies.kernel);
      const prototype = (kind: string) => d.objects.find(({ id }) => id === `%${kind}.prototype%`)!.global;
      const held = wrapperKinds(dependencies, tx);
      return buildWrapperCreateDefinition({
        ...held,
        prototypes: new Map(
          held.kinds.map(({ kind, selector }) => [selector, [{ op: "global.get", index: prototype(kind) }]]),
        ),
        initializer: d.initializer,
        defineDataBody: d.defineDataBody,
        lengthKey: d.lengthKey,
      });
    },
  },
  "js.object.number-format-exact": {
    signature: { params: [F64, I32, I32], results: [EXTERNREF] },
    body: ({ kernel }, tx) =>
      buildNumberExactDecimalBody(nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout),
  },
  "js.object.wrapper-data": {
    signature: { params: [EXTERNREF, EXTERNREF, I32], results: [EXTERNREF] },
    literals: NATIVE_WRAPPER_CONSTRUCTORS.flatMap((kind) =>
      WRAPPER_METHODS.map((name) => wrapperMethodMessage(kind, name)),
    ),
    body: (dependencies, tx) => {
      const { kernel } = dependencies;
      const d = nativeBuiltinFunctionOperands(tx, kernel);
      const key = literalKey(tx, dependencies);
      const held = wrapperKinds(dependencies, tx);
      const binding = nativeBuiltinFunctionSingletonBindings(tx, kernel);
      const method = (kind: string, name: (typeof WRAPPER_METHODS)[number]) => ({
        value: [
          {
            op: "call",
            funcIdx: binding(realmMethodId(kind + ".prototype", name)).getter.handle,
          } as Instr,
        ],
        throwTypeError: builtinTypeError(d, key(wrapperMethodMessage(kind, name))),
      });
      return buildWrapperDataDefinition({
        ...held,
        kinds: held.kinds.map((row) => ({ ...row, methods: WRAPPER_METHODS.map((name) => method(row.kind, name)) })),
        undefinedGlobal: d.undefinedGlobal,
        sameValue: d.sameValue,
      });
    },
  },
  "js.object.has-own": {
    signature: { params: [EXTERNREF, EXTERNREF, I32], results: [I32] },
    body: ({ layouts, kernel }) =>
      buildSourceObjectHasOwnDefinition({
        entryTypeIdx: layouts.propEntry.typeIndex,
        findOwn: kernel.functions.findOwn.handle,
      }),
  },
  // (#7692) Each key a realm literal, each held object read once the realm is initialized.
  "js.object.unheld": {
    signature: { params: [EXTERNREF, EXTERNREF, I32], results: [I32] },
    body: (dependencies, tx) => {
      const { kernel, unheld } = dependencies;
      if (!unheld) fail("missing the realm's unheld keys");
      const key = literalKey(tx, dependencies);
      const operands = { ...nativeBuiltinFunctionOperands(tx, kernel), findOwn: kernel.functions.findOwn.handle };
      return buildSourceObjectUnheldDefinition(operands, {
        anyReceiver: unheld.anyReceiver.map(key),
        objects: unheld.objects.map(({ object, keys, blocking }) => ({
          object: heldObject(tx, kernel, object),
          keys: keys.map(key),
          blocking,
        })),
      });
    },
  },
  "js.object.delete": { binds: ({ kernel, buffers }) => buffers?.typedArrays?.delete ?? kernel.functions.deleteOwn },
  "js.object.string-buffer": {
    signature: { params: [F64], results: [EXTERNREF] },
    body: ({ kernel }, tx) =>
      buildStringBuffer(nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout),
  },
  "js.object.string-buffer-put": {
    signature: { params: [EXTERNREF, F64, F64], results: [] },
    body: ({ kernel }, tx) =>
      buildStringBufferPut(nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout),
  },
  "js.object.own-names": ownKeyListRow("js.object.own-names"),
  "js.object.own-enumerable-names": ownKeyListRow("js.object.own-enumerable-names"),
  "js.object.own-keys": ownKeyListRow("js.object.own-keys"),
  "js.object.for-in-keys": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel }, tx) =>
      buildForInKeysDefinition({
        ...nativeBuiltinFunctionOperands(tx, kernel),
        ownKeys: kernel.functions.ownKeys.handle,
        ownDescriptor: kernel.functions.ownDescriptor.handle,
        anyStrTypeIdx: nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout.anyStrTypeIdx,
        ...(kernel.storedOwnKeys && { storedOwnKeys: kernel.storedOwnKeys.handle }),
      }),
  },
  "js.object.key-list-length": {
    signature: { params: [EXTERNREF], results: [I32] },
    body: ({ kernel }, tx) => ({
      locals: [],
      body: argumentVectorLength(nativeBuiltinFunctionOperands(tx, kernel), [{ op: "local.get", index: 0 }]),
    }),
  },
  "js.object.key-list-get": {
    signature: { params: [EXTERNREF, I32], results: [EXTERNREF] },
    body: ({ kernel }, tx) => ({
      locals: [],
      body: argumentVectorElement(
        nativeBuiltinFunctionOperands(tx, kernel),
        [{ op: "local.get", index: 0 }],
        [{ op: "local.get", index: 1 }],
      ),
    }),
  },
} as const satisfies Readonly<Partial<Record<OrdinaryObjectRuntimeFeature, Row>>>;
/** A contract the realm serves. */
export type NativeSourceObjectFeature = keyof typeof ROWS;
const isServed = (feature: OrdinaryObjectRuntimeFeature): feature is NativeSourceObjectFeature =>
  Object.hasOwn(ROWS, feature);
const servedKey = (realmKey: string, feature: NativeSourceObjectFeature) => realmKey + ":source-objects:" + feature;

/**
 * The key the program's call rows bind for `feature` in the realm keyed `realmKey`, or `undefined` when the contract
 * has no native source provider.
 */
export function nativeSourceObjectResourceKey(
  realmKey: string,
  feature: OrdinaryObjectRuntimeFeature,
): string | undefined {
  return isServed(feature) ? servedKey(realmKey, feature) : undefined;
}

const rowOf = (feature: NativeSourceObjectFeature): Row => ROWS[feature];
const adapterOf = (feature: NativeSourceObjectFeature): Extract<Row, { body: Body }> | undefined => {
  const row = rowOf(feature);
  return "body" in row ? row : undefined;
};
/** Whether the adapter converts descriptor attributes with ToBoolean. */
export const nativeSourceObjectReadsDescriptor = (feature: OrdinaryObjectRuntimeFeature): boolean =>
  isServed(feature) && adapterOf(feature)?.readsDescriptors === true;
/**
 * (#7739) Whether a realm needs the dynamic value owner's ToBoolean: a served contract that reads a descriptor
 * (ToPropertyDescriptor) or a held `flags` getter (§22.2.6.4). The planner reserves ToBoolean from this answer.
 */
export const nativeRealmNeedsToBoolean = (
  intrinsics: readonly string[],
  features: readonly OrdinaryObjectRuntimeFeature[],
): boolean => heldRegExpAccessors(intrinsics).includes("flags") || features.some(nativeSourceObjectReadsDescriptor);
/** (#7354 O1) The realm string literals the served contracts read: an adapter's body, (#7350 B3e) a bound function. */
export function nativeSourceObjectLiterals(features: readonly OrdinaryObjectRuntimeFeature[]): readonly string[] {
  return [
    ...new Set(
      features.filter(isServed).flatMap((feature) => {
        const row: Row = ROWS[feature];
        return row.literals ?? [];
      }),
    ),
  ];
}
/** The function serving one called contract, under the key its call rows bind. */
export interface NativeSourceObjectFunction {
  readonly feature: NativeSourceObjectFeature;
  readonly key: string;
  readonly token: FunctionReservation;
}
export interface NativeSourceObjectReservations {
  /** One row per contract the program calls, in contract order. */
  readonly served: readonly NativeSourceObjectFunction[];
}
interface Owner {
  readonly tx: PhysicalModuleReservations;
  /** Each served adapter's own helpers (`OwnHelper`), in its order. */
  readonly own: ReadonlyMap<NativeSourceObjectFeature, readonly OwnReservation[]>;
  /** ToPropertyDescriptor, when a served adapter reads descriptors. */
  readonly toPropertyDescriptor?: FunctionReservation;
  /** (#7771) The JSON parser pack (`native-json-parse.ts`), when the program calls `js.object.json-parse`. */
  readonly json?: ReturnType<typeof reserveJsonParser>;
  readonly casing?: ReturnType<typeof reserveStringCase>;
  readonly dependencies: NativeSourceObjectDependencies;
  readonly identities: NativeSourceObjectDependencies;
  filled: boolean;
}
const owners = new WeakMap<NativeSourceObjectReservations, Owner>();
function fail(detail: string): never {
  throw new Error("native source objects: " + detail);
}
function requireOwner(tx: PhysicalModuleReservations, pack: NativeSourceObjectReservations): Owner {
  const owner = owners.get(pack);
  if (!owner || owner.tx !== tx) fail("foreign or copied owner");
  for (const key of Object.keys(owner.identities) as (keyof NativeSourceObjectDependencies)[])
    if (owner.dependencies[key] !== owner.identities[key]) fail("substituted dependency identity");
  return owner;
}

/** A function per served contract the program calls: an adapter reserved here, or the realm function a row binds. */
export function reserveNativeSourceObjectResources(
  tx: PhysicalModuleReservations,
  realmKey: string,
  features: readonly OrdinaryObjectRuntimeFeature[],
  dependencies: NativeSourceObjectDependencies,
): NativeSourceObjectReservations {
  const planned = new Set(features);
  if (planned.has("js.object.try-array-backward-mask-scan")) {
    // Use the canonical probe rows so the compact-record lowering can also
    // specialize the scanner's element field reads.
    planned.add("js.object.try-array-index-read");
    planned.add("js.object.try-element-field-read");
  }
  if (planned.has("js.object.try-cursor-slice-advance")) {
    planned.add("js.object.try-read-string-prototype-data");
    planned.add("js.object.string-substring");
  }
  const served = [...planned]
    .filter(isServed)
    .sort()
    .map((feature) => {
      const key = servedKey(realmKey, feature);
      const row: Row = ROWS[feature];
      const token =
        "binds" in row
          ? row.binds(dependencies)
          : tx.reserveFunction(key, key, { params: [...row.signature.params], results: [...row.signature.results] });
      return Object.freeze({ feature, key, token });
    });
  const reserveHelper = (name: keyof typeof RECORD_SIGNATURES) => {
    const key = realmKey + ":source-objects:helper:" + name;
    const { params, results } = RECORD_SIGNATURES[name];
    return tx.reserveFunction(key, key, { params: [...params], results: [...results] });
  };
  const readsDescriptors = features.some(nativeSourceObjectReadsDescriptor);
  if (readsDescriptors && !dependencies.toBoolean) fail("descriptor conversion requires the planned ToBoolean");
  const toPropertyDescriptor = readsDescriptors ? reserveHelper("toPropertyDescriptor") : undefined;
  const own = new Map(
    served.flatMap(({ feature }) => {
      const rows = adapterOf(feature)?.own;
      if (rows === undefined) return [];
      const reserved = rows.map(({ name, signature, servedAs }): OwnReservation => {
        const row = served.find((candidate) => candidate.feature === servedAs);
        if (row !== undefined) return { token: row.token, filled: false };
        const key = realmKey + ":source-objects:helper:" + name;
        const params = { params: [...signature.params], results: [...signature.results] };
        return { token: tx.reserveFunction(key, key, params), filled: true };
      });
      return [[feature, reserved] as const];
    }),
  );
  // (#7771) The parser is one pack with its own types, so no `OwnHelper` row: its entry is the adapter's helper,
  // filled with the pack.
  const json = features.includes("js.object.json-parse") ? reserveJsonParser(tx, realmKey, dependencies) : undefined;
  if (json) own.set("js.object.json-parse", [{ token: json.reviver.f.parse, filled: false }]);
  const casing = reserveStringCase(tx, realmKey, dependencies, features);
  for (const { feature, fn } of casing?.mappings ?? []) own.set(feature, [{ token: fn, filled: false }]);
  const pack = Object.freeze({ served: Object.freeze(served) });
  owners.set(pack, {
    tx,
    toPropertyDescriptor,
    own,
    json,
    casing,
    dependencies,
    identities: Object.freeze({ ...dependencies }),
    filled: false,
  });
  return pack;
}

/** The own helpers this pack reserved and fills (a served row's function is the row's). */
const filledOwn = ({ own }: Owner): readonly FunctionReservation[] =>
  [...own.values()].flat().flatMap(({ token, filled }) => (filled ? [token] : []));
/** (#7771) The JSON parser pack's functions, which this pack inventories whole (`fillJsonParser` fills them). */
const jsonFunctions = ({ json }: Owner): readonly FunctionReservation[] =>
  json ? [...Object.values(json.f), ...Object.values(json.decimal), ...Object.values(json.reviver.f)] : [];
/** Physical types allocated only by the requested JSON and String algorithms. */
export function nativeSourceObjectTypes(tx: PhysicalModuleReservations, pack: NativeSourceObjectReservations) {
  const { json, casing } = requireOwner(tx, pack);
  return [...(json ? [json.cursor, json.limbs, json.reviver.record] : []), ...(casing ? [casing.array] : [])];
}

export function nativeSourceObjectGlobals(tx: PhysicalModuleReservations, pack: NativeSourceObjectReservations) {
  return requireOwner(tx, pack).casing?.globals.map(({ token }) => token) ?? [];
}

/** The functions this pack owns: its adapters and their helpers. A bound function stays in its producer's inventory. */
export function nativeSourceObjectReservationInventory(
  tx: PhysicalModuleReservations,
  pack: NativeSourceObjectReservations,
): readonly FunctionReservation[] {
  const owner = requireOwner(tx, pack);
  return [
    ...pack.served.filter((row) => adapterOf(row.feature)).map((row) => row.token),
    ...filledOwn(owner),
    ...jsonFunctions(owner),
    ...(owner.casing?.functions ?? []),
    ...(owner.toPropertyDescriptor ? [owner.toPropertyDescriptor] : []),
  ];
}
export function fillNativeSourceObjectResources(
  tx: PhysicalModuleReservations,
  pack: NativeSourceObjectReservations,
): ReadonlyMap<number, readonly Instr[]> {
  const owner = requireOwner(tx, pack);
  if (owner.filled) fail("duplicate canonical fill");
  const { toPropertyDescriptor } = owner;
  const handles: Helpers = toPropertyDescriptor && { toPropertyDescriptor: toPropertyDescriptor.handle };
  if (toPropertyDescriptor)
    tx.fillFunction(
      toPropertyDescriptor,
      buildToPropertyDescriptorDefinition(
        objectStaticOperands(owner.dependencies, tx),
        owner.dependencies.toBoolean!.handle,
      ),
    );
  if (owner.casing) fillStringCase(tx, owner.casing, owner.dependencies);
  if (owner.json) fillJsonParser(tx, owner.json, owner.dependencies);
  for (const [feature, reserved] of owner.own)
    reserved.forEach(({ token, filled }, index) => {
      if (filled) tx.fillFunction(token, adapterOf(feature)!.own![index]!.body(owner.dependencies, tx));
    });
  const realmValues = new Map<number, readonly Instr[]>();
  for (const { feature, token } of pack.served) {
    const adapter = adapterOf(feature);
    if (!adapter) continue;
    const own = (owner.own.get(feature) ?? []).map(({ token }) => token.handle);
    const { locals, body, intrinsicValues } = adapter.body(owner.dependencies, tx, handles, own);
    tx.fillFunction(token, withTypedArrayAccessOf(owner.dependencies, feature, { locals, body }));
    for (const { selector, value } of intrinsicValues ?? []) realmValues.set(selector, value);
  }
  owner.filled = true;
  return realmValues;
}

/** The canonical fill ran, and every served function (adapter or bound) is completed. */
export function requireCompletedNativeSourceObjects(
  tx: PhysicalModuleReservations,
  pack: NativeSourceObjectReservations,
): NativeSourceObjectReservations {
  const owner = requireOwner(tx, pack);
  if (!owner.filled) fail("missing canonical fill");
  for (const type of nativeSourceObjectTypes(tx, pack)) tx.physicalIndex(type);
  for (const token of nativeSourceObjectGlobals(tx, pack)) tx.assertCompletedReservation(token);
  for (const token of [
    ...pack.served.map((row) => row.token),
    ...filledOwn(owner),
    ...jsonFunctions(owner),
    ...(owner.casing?.functions ?? []),
    ...(owner.toPropertyDescriptor ? [owner.toPropertyDescriptor] : []),
  ])
    tx.assertCompletedReservation(token);
  return pack;
}
