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
import { hasSourceClosureLayout } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import type {
  FunctionReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import { DATE_UTC_DEFAULTS } from "../../../shared/contracts/date-utc.js";
import { buildDateDaysFromCivil, buildDateUTC } from "../../../runtime/wasmgc/values/date-calendar-bodies.js";
import { buildComputedPropertyKnown } from "../../../runtime/wasmgc/values/builtin-function-prototype-bodies.js";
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
  buildSourceObjectInheritsDefinition,
  buildSourceObjectGetDefinition,
  buildSourceObjectSetDefinition,
  buildSourceObjectHasDefinition,
  buildSourceObjectIntrinsicDefinition,
  buildSourceObjectHasOwnDefinition,
  sourceObjectCreate,
  type SourceObjectCreateOperands,
  type SourceObjectDefinition,
} from "../../../runtime/wasmgc/values/source-object-bodies.js";
import {
  buildSourceFunctionInitDefinition,
  buildSourceFunctionIsConstructorDefinition,
} from "../../../runtime/wasmgc/values/source-function-object-bodies.js";
import { buildForInKeysDefinition } from "../../../runtime/wasmgc/values/own-key-walk-bodies.js";
import { argumentVectorElement, argumentVectorLength } from "../../../runtime/wasmgc/values/argument-vector-bodies.js";
import { buildToBooleanBody, buildToBooleanLocals } from "../../../runtime/wasmgc/values/primitive-layouts.js";
import {
  buildToPropertyDescriptorDefinition,
  DESCRIPTOR_RECORD_LITERALS,
} from "../../../runtime/wasmgc/values/descriptor-record-bodies.js";
import {
  buildDescriptorDefineDefinition,
  buildDescriptorsDefineDefinition,
  buildOwnDescriptorDefinition,
  buildSetIntegrityDefinition,
  buildTestIntegrityDefinition,
  type ObjectStaticOperands,
} from "../../../runtime/wasmgc/values/object-static-bodies.js";
import { buildStringCharCodeAtDefinition } from "../../../runtime/wasmgc/values/string-char-code-at-body.js";
import { buildStringSplitDefinition } from "../../../runtime/wasmgc/values/realm-string-split.js";
import { buildStringIndexOfDefinition } from "../../../runtime/wasmgc/values/string-index-of-body.js";
import { buildStringLastIndexOfDefinition } from "../../../runtime/wasmgc/values/string-last-index-of-body.js";
import { buildStringSubstringDefinition } from "../../../runtime/wasmgc/values/string-substring-body.js";
import { buildStringTrimDefinition } from "../../../runtime/wasmgc/values/string-trim-body.js";
import { flattenStringParam } from "../../../runtime/wasmgc/values/string-flatten-bodies.js";
import {
  buildParseFloatDefinition,
  buildParseIntDefinition,
  type ParseNumberBindings,
} from "../../../runtime/wasmgc/values/parse-number-bodies.js";
import { builtinTypeError } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  nativeBuiltinFunctionOperands,
  nativeBuiltinFunctionSingletonBinding,
  type NativeBuiltinFunctionReservations,
} from "./native-builtin-functions.js";
import {
  DATE_PROTOTYPE_ID,
  NATIVE_REALM_CATALOG,
  NATIVE_VALUE_INTRINSICS,
  SLOPPY_FUNCTION_OWN_CALLER_KEY,
  FUNCTION_PROTOTYPE_ID,
  OBJECT_PROTOTYPE_ID,
  NATIVE_WRAPPER_CONSTRUCTORS,
  realmMethodId,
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
  nativePartialOwnKeyReceivers,
  nativeRealmOwnPropertyNamesDefinition,
  type NativeRealmArrays,
} from "./native-realm-arrays.js";
import { nativeBuiltinFunctionRequestDependencies } from "./native-builtin-function-requests.js";
import { nativeStringLiteralInstrs } from "./native-string-literals.js";
import type { NativeErrorReservations } from "./native-errors.js";
import {
  nativeDescriptorStringWrapperType,
  type NativeObjectDescriptorReservations,
} from "./native-object-descriptors.js";
import type { NativeObjectLayoutReservations } from "./native-object-layouts.js";
import type { NativeObjectStorageReservations } from "./native-object-storage.js";
import type { NativeValueReservations } from "./native-values.js";
import type { NativeStringFlattenReservations } from "./native-string-flatten.js";
import type { reserveNativeRealmRegExpMatch, reserveNativeRealmRegExpResources } from "./native-realm-regexp.js";
import type { NativeStringNumberReservations } from "./native-string-number.js";

export interface NativeSourceObjectDependencies {
  readonly flatten: NativeStringFlattenReservations;
  /** (#7697) The string-number scanner, whose power table `parseFloat` scales by. */
  readonly scanner: NativeStringNumberReservations;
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
  readonly regexp?: ReturnType<typeof reserveNativeRealmRegExpResources>;
  readonly regexpMatch?: ReturnType<typeof reserveNativeRealmRegExpMatch>;
}
const EXTERNREF = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;
const F64 = { kind: "f64" } as const;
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
/** (#7354 O1) ToBoolean and ToPropertyDescriptor: one function each, reserved once for every adapter that reads descriptors. */
interface RecordHelpers {
  readonly toBoolean: FuncHandle;
  readonly toPropertyDescriptor: FuncHandle;
}
type Helpers = RecordHelpers | undefined;
type Body = (
  dependencies: NativeSourceObjectDependencies,
  tx: PhysicalModuleReservations,
  helpers: Helpers,
  daysFromCivil?: FuncHandle,
  indexOf?: FuncHandle,
) => SourceObjectDefinition;
/** (#7354 O1) The operands of the `Object` statics' bodies: the kernel's roles and the realm's layouts. */
function objectStaticOperands(
  dependencies: NativeSourceObjectDependencies,
  tx: PhysicalModuleReservations,
): ObjectStaticOperands {
  const { values, layouts, errors, kernel } = dependencies;
  const k = kernel.functions;
  const d = nativeBuiltinFunctionOperands(tx, kernel);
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
  const d = nativeBuiltinFunctionOperands(tx, dependencies.kernel);
  return {
    ...objectStaticOperands(dependencies, tx),
    initializer: d.initializer,
    sameValue: d.sameValue,
    incompleteTargets: nativePartialOwnKeyReceivers(d, "all"),
  };
}
const RECORD_SIGNATURES = {
  toBoolean: { params: [EXTERNREF], results: [I32] },
  toPropertyDescriptor: { params: [EXTERNREF], results: [I32, EXTERNREF, EXTERNREF, EXTERNREF] },
} as const;
/** ToBoolean over the carriers: the dynamic value's own body (`js.value.to_boolean`) on the realm's types. */
function toBooleanDefinition(
  { values, kernel }: NativeSourceObjectDependencies,
  tx: PhysicalModuleReservations,
): SourceObjectDefinition {
  return {
    locals: buildToBooleanLocals(),
    body: buildToBooleanBody({
      anyValueTypeIdx: values.types.anyValue.typeIndex,
      internalizeOnce: true,
      boxNumberTypeIdx: values.types.boxedNumber.typeIndex,
      boxBooleanTypeIdx: values.types.boxedBoolean.typeIndex,
      bigIntTypeIdx: undefined,
      anyStringTypeIdx: nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout.anyStrTypeIdx,
    }),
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
      /** (#7574, #7710) The body formats array index keys (the realm arrays' `indexKey`). */
      readonly formatsIndexKeys?: true;
      /** The realm string literals the body reads beyond the catalog's (`native-realm-literals.ts`). */
      readonly literals?: readonly string[];
    }
  | {
      readonly binds: (dependencies: NativeSourceObjectDependencies) => FunctionReservation;
      /** (#7715) The bound function formats array index keys (RegExp exec's match Array). */
      readonly formatsIndexKeys?: true;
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
  body: ({ kernel, arrays }, tx) => nativeRealmOwnPropertyNamesDefinition(tx, kernel, arrays, contract),
  formatsIndexKeys: true,
});
/** The contracts the realm serves. A new realm-served contract is one row. */
const ROWS = {
  "js.object.create-regexp": {
    binds: ({ regexp }) => regexp?.create ?? fail("missing RegExp storage"),
    literals: ["lastIndex"],
  },
  "js.object.is-regexp": {
    binds: ({ regexp }) => regexp?.isRegExp ?? fail("missing RegExp storage"),
  },
  // (#7699) The flags, the run-time compile and its SyntaxError, then the object `create-regexp` builds.
  "js.object.construct-regexp": {
    binds: ({ regexp }) => regexp?.construct ?? fail("missing RegExp construction"),
    literals: ["lastIndex", "SyntaxError", "Invalid regular expression"],
  },
  "js.object.regexp-match": {
    binds: ({ regexpMatch }) => regexpMatch?.match ?? fail("missing RegExp VM"),
    literals: REGEXP_MATCH_LITERALS,
  },
  // (#7715) The match Array's own keys beyond its indices.
  "js.object.regexp-exec": {
    binds: ({ regexpMatch }) => regexpMatch?.exec ?? fail("missing RegExp VM"),
    literals: [...REGEXP_MATCH_LITERALS, "index", "input", "groups"],
    formatsIndexKeys: true,
  },
  "js.object.date-utc": {
    signature: { params: DATE_UTC_DEFAULTS.map(() => F64), results: [F64] },
    body: (_dependencies, _tx, _helpers, daysFromCivil): SourceObjectDefinition => {
      if (daysFromCivil === undefined) fail("missing days-from-civil helper");
      return buildDateUTC(daysFromCivil);
    },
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
  "js.object.string-char-code-at": {
    signature: { params: [EXTERNREF, I32], results: [F64] },
    body: ({ kernel, flatten }, tx) =>
      buildStringCharCodeAtDefinition(
        nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout,
        flatten.flatten.handle,
        true,
      ),
  },
  "js.object.string-index-of": {
    signature: { params: [EXTERNREF, EXTERNREF, I32], results: [I32] },
    body: ({ kernel, flatten }, tx) => {
      const layout = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout;
      return buildStringIndexOfDefinition(layout, flatten.flatten.handle, layout.anyStrTypeIdx);
    },
  },
  "js.object.string-split": {
    signature: { params: [EXTERNREF, EXTERNREF, F64], results: [EXTERNREF] },
    formatsIndexKeys: true,
    body: ({ kernel, flatten, arrays, descriptors }, tx, _records, _daysFromCivil, indexOf) => {
      if (!arrays?.indexKey || indexOf === undefined) fail("missing String split operands");
      return buildStringSplitDefinition({
        strings: nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout,
        flatten: flatten.flatten.handle,
        indexOf,
        createArray: arrays.create.handle,
        indexKey: arrays.indexKey.handle,
        defineData: descriptors.defineData.handle,
      });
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
  "js.object.string-trim": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel, flatten }, tx) =>
      buildStringTrimDefinition(
        nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout,
        flatten.flatten.handle,
      ),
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
  "js.object.create-default": {
    signature: { params: [], results: [EXTERNREF] },
    body: (dependencies) => buildSourceObjectCreateDefinition(createOperands(dependencies)),
  },
  "js.object.create-with-prototype": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: (dependencies) => buildSourceObjectCreateWithPrototypeDefinition(createOperands(dependencies)),
  },
  "js.object.create-null": { binds: ({ storage }) => storage.createNull },
  "js.object.define-data": { binds: ({ descriptors }) => descriptors.defineData },
  "js.object.define-accessor": { binds: ({ descriptors }) => descriptors.defineAccessor },
  "js.object.create-type-error": { binds: ({ errors }) => errors.newTypeError },
  // (#7350 B3e) Reserved by the substrate exactly where the program calls this contract (`native-realm.ts`).
  "js.object.create-range-error": { binds: ({ errors }) => errors.raised.RangeError!, literals: ["RangeError"] },
  "js.object.get": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel }) => buildSourceObjectGetDefinition({ get: kernel.functions.get.handle }),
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
  "js.object.has": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [I32] },
    body: ({ kernel }) => buildSourceObjectHasDefinition({ has: kernel.functions.has.handle }),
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
  // (#7352) Only a realm that holds the Array family creates arrays, and only it serves the contract.
  "js.object.create-array": { binds: ({ arrays }) => arrays!.create },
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
    body: (dependencies, tx) => {
      const key = literalKey(tx, dependencies);
      return buildSourceFunctionInitDefinition({
        kernel: nativeBuiltinFunctionOperands(tx, dependencies.kernel),
        create: createOperands(dependencies),
        prototypeKey: key("prototype"),
        constructorKey: key("constructor"),
        callerKey: key(SLOPPY_FUNCTION_OWN_CALLER_KEY),
      });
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
  "js.object.inherits": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [I32] },
    body: ({ layouts, kernel }, tx) =>
      buildSourceObjectInheritsDefinition({
        objectTypeIdx: layouts.object.typeIndex,
        sameValue: nativeBuiltinFunctionOperands(tx, kernel).sameValue,
      }),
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
  "js.object.is-extensible": { binds: ({ kernel }) => kernel.functions.isExtensible },
  "js.object.prevent-extensions": { binds: ({ kernel }) => kernel.functions.preventExtensions },
  "js.object.set-integrity": {
    signature: { params: [EXTERNREF, I32], results: [EXTERNREF] },
    literals: ["Cannot freeze object", "Cannot seal object"],
    body: (dependencies, tx) => {
      const operands = objectIntegrityOperands(dependencies, tx);
      const { functions } = dependencies.kernel;
      return buildSetIntegrityDefinition({
        ...operands,
        preventExtensions: functions.preventExtensions.handle,
        defineAttributes: functions.defineAttributes.handle,
        cannotFreeze: operands.typeError("Cannot freeze object"),
        cannotSeal: operands.typeError("Cannot seal object"),
      });
    },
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
    body: ({ kernel }, tx) => {
      const d = nativeBuiltinFunctionOperands(tx, kernel);
      // (#7561, #7609) A held object (a prototype, the global object), (#7574) and the realm's root, is read after the
      // realm's initialization.
      const { root, intrinsics } = kernel.requests.requirements;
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
        if (held) return [{ op: "call", funcIdx: nativeBuiltinFunctionSingletonBinding(tx, kernel, id).getter.handle }];
        const object = d.objects.find((row) => row.id === id);
        return (
          object && [
            { op: "call", funcIdx: d.initializer },
            { op: "global.get", index: object.global },
          ]
        );
      };
      return buildSourceObjectIntrinsicDefinition({
        values: NATIVE_VALUE_INTRINSICS.flatMap((id, selector) => {
          const instrs = value(id);
          return instrs ? [{ selector, value: instrs }] : [];
        }),
      });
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
      const method = (kind: string, name: (typeof WRAPPER_METHODS)[number]) => ({
        value: [
          {
            op: "call",
            funcIdx: nativeBuiltinFunctionSingletonBinding(tx, kernel, realmMethodId(kind + ".prototype", name)).getter
              .handle,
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
  "js.object.delete": { binds: ({ kernel }) => kernel.functions.deleteOwn },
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
  "js.object.for-in-keys": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel }, tx) =>
      buildForInKeysDefinition({
        ...nativeBuiltinFunctionOperands(tx, kernel),
        ownKeys: kernel.functions.ownKeys.handle,
        ownDescriptor: kernel.functions.ownDescriptor.handle,
        anyStrTypeIdx: nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout.anyStrTypeIdx,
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
/** (#7574, #7710, #7715) Whether a served contract formats array index keys, which the realm arrays then reserve. */
export const nativeSourceObjectsFormatIndexKeys = (features: readonly OrdinaryObjectRuntimeFeature[]): boolean =>
  features.some((feature) => isServed(feature) && rowOf(feature).formatsIndexKeys === true);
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
  readonly daysFromCivil?: FunctionReservation;
  readonly splitIndexOf?: FunctionReservation;
  /** The record helpers, when a served adapter reads descriptors. */
  readonly helpers?: { readonly toBoolean: FunctionReservation; readonly toPropertyDescriptor: FunctionReservation };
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
  const served = [...new Set(features)]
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
  const helpers = served.some(({ feature }) => adapterOf(feature)?.readsDescriptors)
    ? { toBoolean: reserveHelper("toBoolean"), toPropertyDescriptor: reserveHelper("toPropertyDescriptor") }
    : undefined;
  const calendarKey = realmKey + ":source-objects:helper:days-from-civil";
  const i64 = { kind: "i64" } as const;
  const daysFromCivil = served.some(({ feature }) => feature === "js.object.date-utc")
    ? tx.reserveFunction(calendarKey, calendarKey, { params: [i64, i64, i64], results: [i64] })
    : undefined;
  const splitIndexKey = realmKey + ":source-objects:helper:split-index-of";
  const splitIndexOf =
    features.includes("js.object.string-split") && !features.includes("js.object.string-index-of")
      ? tx.reserveFunction(splitIndexKey, splitIndexKey, ROWS["js.object.string-index-of"].signature)
      : undefined;
  const pack = Object.freeze({ served: Object.freeze(served) });
  owners.set(pack, {
    tx,
    helpers,
    daysFromCivil,
    splitIndexOf,
    dependencies,
    identities: Object.freeze({ ...dependencies }),
    filled: false,
  });
  return pack;
}

/** The functions this pack owns: its adapters and their helpers. A bound function stays in its producer's inventory. */
export function nativeSourceObjectReservationInventory(
  tx: PhysicalModuleReservations,
  pack: NativeSourceObjectReservations,
): readonly FunctionReservation[] {
  const { helpers, daysFromCivil, splitIndexOf } = requireOwner(tx, pack);
  return [
    ...pack.served.filter((row) => adapterOf(row.feature)).map((row) => row.token),
    ...(daysFromCivil ? [daysFromCivil] : []),
    ...(splitIndexOf ? [splitIndexOf] : []),
    ...(helpers ? [helpers.toBoolean, helpers.toPropertyDescriptor] : []),
  ];
}

export function fillNativeSourceObjectResources(
  tx: PhysicalModuleReservations,
  pack: NativeSourceObjectReservations,
): void {
  const owner = requireOwner(tx, pack);
  if (owner.filled) fail("duplicate canonical fill");
  const { helpers } = owner;
  const handles: Helpers = helpers && {
    toBoolean: helpers.toBoolean.handle,
    toPropertyDescriptor: helpers.toPropertyDescriptor.handle,
  };
  if (helpers) {
    tx.fillFunction(helpers.toBoolean, toBooleanDefinition(owner.dependencies, tx));
    tx.fillFunction(
      helpers.toPropertyDescriptor,
      buildToPropertyDescriptorDefinition(objectStaticOperands(owner.dependencies, tx), handles!.toBoolean),
    );
  }
  if (owner.daysFromCivil) tx.fillFunction(owner.daysFromCivil, buildDateDaysFromCivil());
  if (owner.splitIndexOf)
    tx.fillFunction(owner.splitIndexOf, ROWS["js.object.string-index-of"].body(owner.dependencies, tx));
  const indexOf =
    owner.splitIndexOf?.handle ?? pack.served.find((row) => row.feature === "js.object.string-index-of")?.token.handle;
  for (const { feature, token } of pack.served) {
    const adapter = adapterOf(feature);
    if (adapter)
      tx.fillFunction(token, adapter.body(owner.dependencies, tx, handles, owner.daysFromCivil?.handle, indexOf));
  }
  owner.filled = true;
}

/** The canonical fill ran, and every served function (adapter or bound) is completed. */
export function requireCompletedNativeSourceObjects(
  tx: PhysicalModuleReservations,
  pack: NativeSourceObjectReservations,
): NativeSourceObjectReservations {
  const owner = requireOwner(tx, pack);
  if (!owner.filled) fail("missing canonical fill");
  const { helpers } = owner;
  for (const token of [
    ...pack.served.map((row) => row.token),
    ...(owner.daysFromCivil ? [owner.daysFromCivil] : []),
    ...(owner.splitIndexOf ? [owner.splitIndexOf] : []),
    ...(helpers ? [helpers.toBoolean, helpers.toPropertyDescriptor] : []),
  ])
    tx.assertCompletedReservation(token);
  return pack;
}
