// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O1) The public source-object functions on the realm. A source program reaches an ordinary object only
 * through the `js.object.*` contracts (`ordinary-object-callables.ts`); each contract it calls binds one function
 * here, whose signature is the contract's and whose algorithm is the realm's own. A row either
 *   - adapts the realm (`create-default`, `get`, (#7354 O3) `set`, (#7354 O2b) `has`, (#7354 F1b) `init-function`,
 *     (#7354 C2) `create-with-prototype`, `inherits`, (#7377) `for-in-keys` and its list's `key-list-length`,
 *     `key-list-get`):
 *     a function this module reserves, with the contract's signature and a body (`source-object-bodies.ts`,
 *     `source-function-object-bodies.ts`, `own-key-walk-bodies.ts`, `argument-vector-bodies.ts`) over the realm's
 *     storage, kernel and descriptor packs; or
 *   - binds a realm function as it is (`define-data`, (#7354 O2) `define-accessor`: the descriptor pack's public
 *     defines; (#7354 O4)
 *     `create-type-error`: the invocation substrate's TypeError constructor; (#7354 O1) `create-null`: the storage's
 *     OrdinaryObjectCreate(null)).
 * A contract without a row here has no native source provider yet. (#7354 O1) An adapter that reads descriptors calls
 * the record helpers (`HELPERS`), reserved once and only for a program that calls such a contract.
 */
import type { FunctionReservation, PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { FuncHandle, Instr, ValType } from "../../../wasm/model/instructions.js";
import type { OrdinaryObjectRuntimeFeature } from "../../../ir/runtime/contracts/manifest.js";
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
  type ObjectStaticOperands,
} from "../../../runtime/wasmgc/values/object-static-bodies.js";
import {
  buildOwnKeysDefinition,
  buildPrototypeOfDefinition,
  buildSetIntegrityDefinition,
  buildTestIntegrityDefinition,
  type ObjectIntegrityOperands,
} from "../../../runtime/wasmgc/values/object-integrity-bodies.js";
import { buildStringIndexKeyDefinition } from "../../../runtime/wasmgc/values/string-index-key-body.js";
import { buildStringTrimDefinition } from "../../../runtime/wasmgc/values/string-trim-body.js";
import { builtinTypeError } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { abortWhereIdentityOnly } from "../../../runtime/wasmgc/values/builtin-function-property-bodies.js";
import { abortWhereRealmObject } from "../../../runtime/wasmgc/values/builtin-function-prototype-bodies.js";
import {
  nativeBuiltinFunctionOperands,
  nativeBuiltinFunctionSingletonBinding,
  type NativeBuiltinFunctionReservations,
} from "./native-builtin-functions.js";
import {
  NATIVE_VALUE_INTRINSICS,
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
import type { NativeRealmArrays } from "./native-realm-arrays.js";
import { nativeBuiltinFunctionRequestDependencies } from "./native-builtin-function-requests.js";
import { nativeStringLiteralInstrs } from "./native-string-literals.js";
import type { NativeErrorReservations } from "./native-errors.js";
import type { NativeObjectDescriptorReservations } from "./native-object-descriptors.js";
import type { NativeObjectLayoutReservations } from "./native-object-layouts.js";
import type { NativeObjectStorageReservations } from "./native-object-storage.js";
import type { NativeValueReservations } from "./native-values.js";
import type { NativeStringFlattenReservations } from "./native-string-flatten.js";

export interface NativeSourceObjectDependencies {
  readonly flatten: NativeStringFlattenReservations;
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
}
const EXTERNREF = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;
const F64 = { kind: "f64" } as const;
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
type Signature = { readonly params: readonly ValType[]; readonly results: readonly ValType[] };
/** The handles of the helpers (`HELPERS`) the program's adapters call. */
type Helpers = Partial<Record<HelperName, FuncHandle>>;
type Body = (
  dependencies: NativeSourceObjectDependencies,
  tx: PhysicalModuleReservations,
  helpers: Helpers,
  /** The contracts the program calls. */
  served: ReadonlySet<OrdinaryObjectRuntimeFeature>,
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
/** (#7670) The operands of the integrity bodies: the kernel's extensibility roles beside the statics' walk and define. */
function integrityOperands(
  dependencies: NativeSourceObjectDependencies,
  tx: PhysicalModuleReservations,
): ObjectIntegrityOperands {
  const { kernel } = dependencies;
  const d = nativeBuiltinFunctionOperands(tx, kernel);
  return {
    ...objectStaticOperands(dependencies, tx),
    preventExtensions: kernel.functions.preventExtensions.handle,
    isExtensible: kernel.functions.isExtensible.handle,
    abortWhereIdentityOnly: (object) => abortWhereIdentityOnly(d, object),
    abortWhereRealmObject: (object) => abortWhereRealmObject(d, object),
  };
}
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
 * A function several adapters call, reserved once and only for a program that calls such an adapter: (#7354 O1)
 * ToBoolean and ToPropertyDescriptor, which calls it; (#7670) ToString of an array index. In reservation order.
 */
const HELPERS = {
  toBoolean: { signature: { params: [EXTERNREF], results: [I32] }, definition: toBooleanDefinition },
  toPropertyDescriptor: {
    signature: { params: [EXTERNREF], results: [I32, EXTERNREF, EXTERNREF, EXTERNREF] },
    definition: (dependencies, tx, helpers) =>
      buildToPropertyDescriptorDefinition(objectStaticOperands(dependencies, tx), helpers.toBoolean!),
  },
  indexKey: {
    signature: { params: [I32], results: [EXTERNREF] },
    definition: ({ kernel }, tx) => {
      const { layout } = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings;
      return buildStringIndexKeyDefinition(layout.nativeStrTypeIdx, layout.nativeStrDataTypeIdx);
    },
  },
} as const satisfies Readonly<
  Record<
    string,
    {
      readonly signature: Signature;
      readonly definition: (
        dependencies: NativeSourceObjectDependencies,
        tx: PhysicalModuleReservations,
        helpers: Partial<Record<string, FuncHandle>>,
      ) => SourceObjectDefinition;
    }
  >
>;
type HelperName = keyof typeof HELPERS;
const HELPER_NAMES = Object.keys(HELPERS) as HelperName[];
const DESCRIPTOR_HELPERS = ["toBoolean", "toPropertyDescriptor"] as const;
/**
 * An adapter (the contract signature it reserves, its body over the realm's packs and the helpers it calls) or a
 * bound realm function.
 */
type Row =
  | {
      readonly signature: Signature;
      readonly body: Body;
      readonly helpers?: readonly HelperName[];
      /** The realm string literals the body reads beyond the catalog's (`native-realm-literals.ts`). */
      readonly literals?: readonly string[];
    }
  | {
      readonly binds: (dependencies: NativeSourceObjectDependencies) => FunctionReservation;
      /** (#7350 B3e) The realm string literals the bound function reads beyond the catalog's (an error's name). */
      readonly literals?: readonly string[];
    };
/** The contracts the realm serves. A new realm-served contract is one row. */
const ROWS = {
  "js.object.string-trim": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel, flatten }, tx) =>
      buildStringTrimDefinition(
        nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout,
        flatten.flatten.handle,
      ),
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
  "js.object.create-range-error": { binds: ({ errors }) => errors.newRangeError!, literals: ["RangeError"] },
  "js.object.get": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel }) => buildSourceObjectGetDefinition({ get: kernel.functions.get.handle }),
  },
  "js.object.set": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF], results: [I32] },
    body: ({ kernel, arrays }, tx, _helpers, served) =>
      buildSourceObjectSetDefinition(
        nativeBuiltinFunctionOperands(tx, kernel),
        arrays?.define.handle,
        served.has("js.object.set-integrity"),
      ),
  },
  "js.object.has": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [I32] },
    body: ({ kernel }) => buildSourceObjectHasDefinition({ has: kernel.functions.has.handle }),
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
        callerKey: key("caller"),
      });
    },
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
    helpers: DESCRIPTOR_HELPERS,
    literals: DESCRIPTOR_RECORD_LITERALS,
    body: (dependencies, tx, helpers) =>
      buildDescriptorDefineDefinition(objectStaticOperands(dependencies, tx), helpers.toPropertyDescriptor!),
  },
  "js.object.descriptors-define": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [] },
    helpers: DESCRIPTOR_HELPERS,
    literals: DESCRIPTOR_RECORD_LITERALS,
    body: (dependencies, tx, helpers) =>
      buildDescriptorsDefineDefinition(objectStaticOperands(dependencies, tx), helpers.toPropertyDescriptor!),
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
  "js.object.set-integrity": {
    signature: { params: [EXTERNREF, I32], results: [] },
    body: (dependencies, tx) => buildSetIntegrityDefinition(integrityOperands(dependencies, tx)),
  },
  "js.object.test-integrity": {
    signature: { params: [EXTERNREF, I32], results: [I32] },
    body: (dependencies, tx) => buildTestIntegrityDefinition(integrityOperands(dependencies, tx)),
  },
  // Only a realm that holds the Array family serves it (`native-realm-requirements.ts`).
  "js.object.own-keys": {
    signature: { params: [EXTERNREF, I32], results: [EXTERNREF] },
    helpers: ["indexKey"],
    body: (dependencies, tx, helpers) =>
      buildOwnKeysDefinition({
        ...objectStaticOperands(dependencies, tx),
        anyStrTypeIdx: nativeBuiltinFunctionRequestDependencies(tx, dependencies.kernel.requests).strings.layout
          .anyStrTypeIdx,
        createArray: dependencies.arrays!.create.handle,
        indexKey: helpers.indexKey!,
        defineOwn: dependencies.descriptors.defineData.handle,
        abortWhereRealmObject: (object) =>
          abortWhereRealmObject(nativeBuiltinFunctionOperands(tx, dependencies.kernel), object),
      }),
  },
  "js.object.prototype-of": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel }, tx) => buildPrototypeOfDefinition(nativeBuiltinFunctionOperands(tx, kernel)),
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

const adapterOf = (feature: NativeSourceObjectFeature): Extract<Row, { body: Body }> | undefined => {
  const row: Row = ROWS[feature];
  return "body" in row ? row : undefined;
};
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
  /** The helpers the served adapters call, in `HELPERS` order. */
  readonly helpers: readonly (readonly [HelperName, FunctionReservation])[];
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
  const called = new Set(served.flatMap(({ feature }) => adapterOf(feature)?.helpers ?? []));
  const helpers = HELPER_NAMES.filter((name) => called.has(name)).map((name) => {
    const key = realmKey + ":source-objects:helper:" + name;
    const { params, results } = HELPERS[name].signature;
    return [name, tx.reserveFunction(key, key, { params: [...params], results: [...results] })] as const;
  });
  const pack = Object.freeze({ served: Object.freeze(served) });
  owners.set(pack, { tx, helpers, dependencies, identities: Object.freeze({ ...dependencies }), filled: false });
  return pack;
}

/** The functions this pack owns: its adapters and their helpers. A bound function stays in its producer's inventory. */
export function nativeSourceObjectReservationInventory(
  tx: PhysicalModuleReservations,
  pack: NativeSourceObjectReservations,
): readonly FunctionReservation[] {
  const { helpers } = requireOwner(tx, pack);
  return [
    ...pack.served.filter((row) => adapterOf(row.feature)).map((row) => row.token),
    ...helpers.map(([, token]) => token),
  ];
}

export function fillNativeSourceObjectResources(
  tx: PhysicalModuleReservations,
  pack: NativeSourceObjectReservations,
): void {
  const owner = requireOwner(tx, pack);
  if (owner.filled) fail("duplicate canonical fill");
  const handles: Helpers = Object.fromEntries(owner.helpers.map(([name, token]) => [name, token.handle]));
  for (const [name, token] of owner.helpers)
    tx.fillFunction(token, HELPERS[name].definition(owner.dependencies, tx, handles));
  const served = new Set(pack.served.map((row) => row.feature));
  for (const { feature, token } of pack.served) {
    const adapter = adapterOf(feature);
    if (adapter) tx.fillFunction(token, adapter.body(owner.dependencies, tx, handles, served));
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
  for (const token of [...pack.served.map((row) => row.token), ...owner.helpers.map(([, token]) => token)])
    tx.assertCompletedReservation(token);
  return pack;
}
