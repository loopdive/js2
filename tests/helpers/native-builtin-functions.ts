// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createEmptyModule } from "../../src/ir/types.js";
import { PhysicalModuleReservations } from "../../src/wasm/physical/module-reservations.js";
import type { ValType } from "../../src/wasm/model/instructions.js";
import { deriveNativeObjectAccessRequirements } from "../../src/ir/program/native-object-access-requirements.js";
import { deriveNativeValueResourcePlan } from "../../src/ir/program/native-value-resources.js";
import {
  reserveNativeValueResources,
  fillNativeValueResources,
} from "../../src/backend/wasmgc/resources/native-values.js";
import {
  reserveNativeBooleanResources,
  fillNativeBooleanResources,
} from "../../src/backend/wasmgc/resources/native-booleans.js";
import {
  declareNativeBigIntResources,
  reserveNativeBigIntResources,
  fillNativeBigIntResources,
} from "../../src/backend/wasmgc/resources/native-bigint.js";
import {
  reserveNativeStringLiteralResources,
  fillNativeStringLiteralResources,
} from "../../src/backend/wasmgc/resources/native-string-literals.js";
import {
  reserveNativeStringFlattenResources,
  fillNativeStringFlattenResources,
} from "../../src/backend/wasmgc/resources/native-string-flatten.js";
import {
  reserveNativeStringEqualityResources,
  fillNativeStringEqualityResources,
} from "../../src/backend/wasmgc/resources/native-string-equality.js";
import {
  reserveNativeStringNumberResources,
  fillNativeStringNumberResources,
} from "../../src/backend/wasmgc/resources/native-string-number.js";
import {
  reserveNativeSymbolCarrierResources,
  fillNativeSymbolCarrierResources,
} from "../../src/backend/wasmgc/resources/native-symbol-carrier.js";
import {
  declareNativeObjectLayouts,
  reserveNativeObjectLayouts,
} from "../../src/backend/wasmgc/resources/native-object-layouts.js";
import { declareNativeObjectLookupResources } from "../../src/backend/wasmgc/resources/native-object-access-declarations.js";
import {
  reserveNativeObjectLookupResources,
  fillNativeObjectLookupResources,
} from "../../src/backend/wasmgc/resources/native-object-access.js";
import {
  declareNativeObjectStorageResources,
  reserveNativeObjectStorageResources,
  fillNativeObjectStorageResources,
} from "../../src/backend/wasmgc/resources/native-object-storage.js";
import {
  declareNativeObjectSameValueResources,
  reserveNativeObjectSameValueResources,
  fillNativeObjectSameValueResources,
} from "../../src/backend/wasmgc/resources/native-object-same-value.js";
import {
  reserveNativeErrorResources,
  fillNativeErrorResources,
} from "../../src/backend/wasmgc/resources/native-errors.js";
import {
  NATIVE_OBJECT_DESCRIPTOR_LITERALS,
  declareNativeObjectDescriptorResources,
  reserveNativeObjectDescriptorResources,
  fillNativeObjectDescriptorResources,
} from "../../src/backend/wasmgc/resources/native-object-descriptors.js";
import { descriptorSource } from "./native-descriptor-fixture.js";
import { deriveNativeVectorResourcePlan } from "../../src/ir/program/native-vector-resources.js";
import { reserveNativeVectorTypes } from "../../src/backend/wasmgc/resources/native-vectors.js";
import { createVectorBaseType } from "../../src/runtime/wasmgc/values/vector-grow-store.js";
import {
  declareNativeArgumentVectorResources,
  reserveNativeArgumentVectorResources,
  fillNativeArgumentVectorResources,
} from "../../src/backend/wasmgc/resources/native-argument-vectors.js";
import {
  declareNativeBuiltinFunctionResources,
  reserveNativeBuiltinFunctionResources,
  fillNativeBuiltinFunctionResources,
  requireCompletedNativeBuiltinFunctionKernel,
} from "../../src/backend/wasmgc/resources/native-builtin-functions.js";
import {
  NATIVE_BUILTIN_FUNCTION_LITERALS,
  type NativeBuiltinFunctionRequirements,
} from "../../src/backend/wasmgc/resources/native-builtin-function-requests.js";
import { planNativeSourceClosureRequirements } from "../../src/ir/program/native-source-closure-requirements.js";
import {
  beginNativeSourceClosureEmission,
  bindNativeSourceClosureUnits,
  nativeSourceClosureResolver,
  fillPreparedPrimaryUnit,
  requireCompletedNativeSourceClosures,
} from "../../src/ir/prepared-program/program-native-invocation.js";
import { irUnitCallableBindingId } from "../../src/ir/core/callable-bindings.js";
import type { IrUnitId } from "../../src/shared/contracts/ir-identity.js";
import type { FunctionReservation, PhysicalFunctionSignature } from "../../src/wasm/physical/module-reservations.js";
import type { IrLowerResolver } from "../../src/ir/backend/lower-contracts.js";

const ext: ValType = { kind: "externref" },
  i32: ValType = { kind: "i32" };
export const BUILTIN_TEST_KEYS = [
  "x",
  "prototype",
  "length",
  "name",
  "00",
  "0",
  "2",
  "2147483648",
  "4294967294",
  "4294967295",
  ...Array.from({ length: 24 }, (_, i) => "added" + i),
];
export function builtinRequirements(): NativeBuiltinFunctionRequirements {
  return {
    key: "builtins",
    intrinsics: [
      {
        id: "function-prototype",
        behavior: "function-prototype",
        signatureId: "builtin:function-signature",
        metadataId: "builtin:function-metadata",
        initialName: "",
        initialLength: 0,
        userFormalCount: 0,
        prototype: "object-prototype",
        constructible: false,
        aliases: ["%Function.prototype%", "functionPrototype"],
      },
      {
        id: "throw-type-error",
        behavior: "throw-type-error",
        signatureId: "builtin:throw-signature",
        metadataId: "builtin:throw-metadata",
        initialName: "",
        initialLength: 0,
        userFormalCount: 0,
        prototype: "function-prototype",
        constructible: false,
        aliases: ["%ThrowTypeError%"],
      },
    ],
  };
}
export function builtinFunctionFixture(
  offset = false,
  reserveKernel = true,
  selectedSource = descriptorSource(),
  extensibleOrdinary = false,
  requirements = builtinRequirements(),
) {
  const { program, projection } = selectedSource;
  const access = deriveNativeObjectAccessRequirements(program, projection);
  const valuePlan = deriveNativeValueResourcePlan(program, projection, "native-string");
  const module = createEmptyModule(),
    tx = new PhysicalModuleReservations(module);
  if (offset) {
    tx.reserveType("prefix:rec", {
      kind: "rec",
      types: [
        { kind: "struct", name: "Prefix0", fields: [] },
        { kind: "struct", name: "Prefix1", fields: [{ name: "n", type: i32, mutable: false }] },
      ],
    });
    tx.internFunctionType([i32], [i32], "prefix:signature");
    tx.reserveTag("prefix:tag", { params: [i32], results: [] }, { kind: "defined", name: "prefix" });
    const prefix = tx.reserveFunction("prefix:function", "prefix", { params: [], results: [] });
    const global = tx.reserveGlobal("prefix:global", "prefix", i32, false);
    // Filled only after the shared freeze; no external imports or providers.
    prefixTokens.set(tx, { prefix, global });
  }
  const texts = [
    ...new Set([
      "",
      "TypeError",
      "value",
      "other",
      "missing",
      ...NATIVE_OBJECT_DESCRIPTOR_LITERALS,
      ...NATIVE_BUILTIN_FUNCTION_LITERALS,
      ...BUILTIN_TEST_KEYS,
    ]),
  ];
  const strings = reserveNativeStringLiteralResources(tx, {
    key: "strings",
    utf8Storage: offset,
    literals: [
      ...texts.map((value) => ({ value, encoding: offset ? ("utf8-guaranteed" as const) : ("wtf16" as const) })),
      // Flattening owns a distinct UTF16 empty-result sentinel. Builtin literals
      // above remain first and use actual UTF8 carriers in the displaced fixture.
      ...(offset ? [{ value: "", encoding: "wtf16" as const }] : []),
    ],
  });
  const flatten = reserveNativeStringFlattenResources(tx, "flatten", strings);
  const equality = reserveNativeStringEqualityResources(tx, "equality", flatten, true);
  const scanner = reserveNativeStringNumberResources(tx, valuePlan, flatten);
  const valueDependencies = { strings: { kind: "native-string" as const, stringPack: strings, scanner } };
  const values = reserveNativeValueResources(tx, valuePlan, valueDependencies);
  const booleans = reserveNativeBooleanResources(tx, "booleans", values, valuePlan, valueDependencies);
  const bigintPlan = declareNativeBigIntResources("bigints");
  const bigints = reserveNativeBigIntResources(tx, "bigints", bigintPlan);
  const symbols = reserveNativeSymbolCarrierResources(tx, "symbols", strings);
  const layoutRequirements = { key: "objects", ...(extensibleOrdinary ? { extensible: true as const } : {}) },
    layoutPlan = declareNativeObjectLayouts(layoutRequirements);
  const layouts = reserveNativeObjectLayouts(tx, layoutRequirements, layoutPlan);
  const lookupDependencies = { layouts, layoutPlan, strings, flatten, equality, symbols };
  const lookupPlan = declareNativeObjectLookupResources("lookup", {
    object: layouts.object.key,
    propEntry: layouts.propEntry.key,
    nativeString: "strings:flat",
  });
  const lookup = reserveNativeObjectLookupResources(tx, "lookup", lookupDependencies, lookupPlan);
  const storageDependencies = { lookup, lookupDependencies };
  const storagePlan = declareNativeObjectStorageResources("storage", layouts.object.key);
  const storage = reserveNativeObjectStorageResources(tx, "storage", storageDependencies, storagePlan);
  const sameValueDependencies = {
    values,
    valuePlan,
    valueDependencies,
    booleans,
    bigints,
    bigintPlan,
    strings,
    flatten,
    equality,
  };
  const sameValuePlan = declareNativeObjectSameValueResources("same-value");
  const sameValue = reserveNativeObjectSameValueResources(tx, "same-value", sameValueDependencies, sameValuePlan);
  const errorRequirements = { key: "errors" },
    errorDependencies = { strings, typeErrorTag: -11 };
  const errors = reserveNativeErrorResources(tx, errorRequirements, errorDependencies);
  const vectorPlan = deriveNativeVectorResourcePlan({
    functions: projection.prepared.functions,
    abiEntries: program.abi.entries,
    policy: projection.prepared.manifest.policy,
    providers: projection.prepared.manifest.providers,
    backend: "wasmgc",
    target: "standalone",
  });
  const vectors = reserveNativeVectorTypes(tx, vectorPlan);
  const vectorBase = vectors.base ?? tx.reserveType("arguments:base", createVectorBaseType());
  const argumentPlan = declareNativeArgumentVectorResources({ key: "arguments" }, { vectorBaseKey: vectorBase.key });
  const argumentsPack = reserveNativeArgumentVectorResources(tx, { key: "arguments" }, { vectorBase }, argumentPlan);
  const requestDependencies = { arguments: argumentsPack, argumentPlan, strings };
  const requests = declareNativeBuiltinFunctionResources(tx, requirements, requestDependencies);
  const sourceRequirements = planNativeSourceClosureRequirements(program, projection);
  if (!sourceRequirements) throw Error("genuine getter fixture has no source closure population");
  const carriers = { vectors, vectorPlan };
  const source = beginNativeSourceClosureEmission(tx, sourceRequirements, carriers, requests);
  const { closures, closurePlan } = source.types;
  const sourceSlots = new Map<IrUnitId, FunctionReservation>();
  const sourceSignatures = new Map<IrUnitId, PhysicalFunctionSignature>();
  for (const unit of sourceRequirements.units) {
    const shape = sourceRequirements.shapes.find((row) => row.id === unit.shapeId)!;
    const binding = closures.signatures.find((row) => row.id === shape.signatureId)!.binding;
    const signature = {
      params: [{ kind: "ref" as const, typeIdx: closures.root.typeIndex }, ...binding.info.paramTypes],
      results: binding.info.returnType ? [binding.info.returnType] : [],
    };
    const fn = projection.prepared.functions.find((row) => row.unitId === unit.unitId)!;
    sourceSlots.set(unit.unitId, tx.reserveFunction(irUnitCallableBindingId(unit.unitId), fn.name, signature));
    sourceSignatures.set(unit.unitId, signature);
  }
  const dependencies = {
    access,
    mappedArguments: false,
    storage,
    storageDependencies,
    sameValue,
    sameValueDependencies,
    errors,
    errorRequirements,
    errorDependencies,
    closures,
  };
  const plan = declareNativeObjectDescriptorResources("descriptors");
  const pack = reserveNativeObjectDescriptorResources(tx, "descriptors", dependencies, plan);
  // The program's one exception tag: the kernel throws under it, as the consumer's realm does.
  const exception = tx.reserveTag(
    "physical:exception-tag",
    { params: [ext], results: [] },
    { kind: "defined", name: "__exn" },
  );
  const kernelDependencies = {
    requests,
    closures,
    closurePlan,
    descriptors: pack,
    descriptorDependencies: dependencies,
    exception,
  };
  const kernel = reserveKernel ? reserveNativeBuiltinFunctionResources(tx, kernelDependencies) : undefined;
  return {
    module,
    tx,
    program,
    projection,
    access,
    valuePlan,
    strings,
    flatten,
    equality,
    scanner,
    valueDependencies,
    values,
    booleans,
    bigintPlan,
    bigints,
    symbols,
    layouts,
    lookup,
    lookupDependencies,
    storage,
    storageDependencies,
    sameValue,
    sameValueDependencies,
    sameValuePlan,
    errors,
    errorRequirements,
    errorDependencies,
    closures,
    dependencies,
    plan,
    pack,
    kernel,
    kernelDependencies,
    requirements,
    requests,
    requestDependencies,
    argumentsPack,
    argumentPlan,
    source,
    sourceRequirements,
    carriers,
    sourceSlots,
    sourceSignatures,
    closurePlan,
  };
}
const prefixTokens = new WeakMap<
  PhysicalModuleReservations,
  {
    prefix: ReturnType<PhysicalModuleReservations["reserveFunction"]>;
    global: ReturnType<PhysicalModuleReservations["reserveGlobal"]>;
  }
>();
export function fillDescriptorDependencies(f: ReturnType<typeof builtinFunctionFixture>) {
  const prefix = prefixTokens.get(f.tx);
  if (prefix) {
    f.tx.fillFunction(prefix.prefix, { locals: [], body: [] });
    f.tx.fillGlobal(prefix.global, [{ op: "i32.const", value: 123 }]);
  }
  fillNativeStringLiteralResources(f.tx, f.strings);
  fillNativeStringFlattenResources(f.tx, f.flatten);
  fillNativeStringEqualityResources(f.tx, f.equality);
  fillNativeStringNumberResources(f.tx, f.scanner);
  fillNativeValueResources(f.tx, f.values, f.valueDependencies);
  fillNativeBooleanResources(f.tx, f.booleans);
  fillNativeBigIntResources(f.tx, f.bigints);
  fillNativeSymbolCarrierResources(f.tx, f.symbols);
  fillNativeObjectLookupResources(f.tx, f.lookup);
  fillNativeObjectStorageResources(f.tx, f.storage);
  fillNativeObjectSameValueResources(f.tx, f.sameValue, {
    ordinary: f.layouts.object,
    closure: f.closures.root,
  });
  fillNativeErrorResources(f.tx, f.errors);
}

export function completeBuiltinFunctionFixture(f: ReturnType<typeof builtinFunctionFixture>) {
  if (!f.kernel) throw Error("fixture kernel not reserved");
  f.tx.freezeReservations();
  bindNativeSourceClosureUnits(f.tx, f.source, f.sourceSlots);
  fillDescriptorDependencies(f);
  fillNativeArgumentVectorResources(f.tx, f.argumentsPack);
  fillNativeObjectDescriptorResources(f.tx, f.pack, f.kernel.exception);
  const resolver: IrLowerResolver = {
    ...nativeSourceClosureResolver(f.tx, f.source),
    resolveFunc(reference) {
      const slot = reference.binding.kind === "unit" ? f.sourceSlots.get(reference.binding.unitId) : undefined;
      if (!slot) throw Error("unowned source callable " + reference.name);
      return slot.handle;
    },
    resolveGlobal() {
      throw Error("unexpected source global");
    },
    resolveType() {
      throw Error("unexpected source nominal type");
    },
    internFuncType(signature) {
      return f.tx.internFunctionType(signature.params, signature.results);
    },
  };
  for (const [id, slot] of f.sourceSlots) {
    const fn = f.projection.prepared.functions.find((row) => row.unitId === id)!;
    fillPreparedPrimaryUnit(f.tx, fn, slot, f.sourceSignatures.get(id)!, resolver, f.source);
  }
  requireCompletedNativeSourceClosures(f.tx, f.source);
  fillNativeBuiltinFunctionResources(f.tx, f.kernel);
  requireCompletedNativeBuiltinFunctionKernel(f.tx, f.kernel, f.kernelDependencies);
}

export interface BuiltinFunctionRuntime {
  hintedKey(): object;
  functionPrototype(): object;
  throwTypeError(): object;
  objectPrototype(): object;
  realmIdentity(): object;
  bag(fn: unknown): object;
  getPrototypeOf(fn: unknown): object | null;
  setPrototypeOf(fn: unknown, proto: unknown): number;
  initialName(fn: unknown): object;
  arity(fn: unknown): number;
  match(value: unknown): number;
  key(index: number): object;
  undefinedValue(): object;
  isUtf8String(value: unknown): number;
  boxNumber(value: number): unknown;
  unboxNumber(value: unknown): number;
  newVector(): object;
  push(vector: object, value: unknown): void;
  vectorLength(vector: object): number;
  vectorAt(vector: object, index: number): unknown;
  call(fn: unknown, receiver: unknown, vector: object): unknown;
  directEntry(fn: unknown, receiver: unknown, vector: object): unknown;
  method0(fn: unknown, receiver: unknown): unknown;
  method1(fn: unknown, receiver: unknown, a: unknown): unknown;
  method3(fn: unknown, receiver: unknown, a: unknown, b: unknown, c: unknown): unknown;
  construct(fn: unknown, receiver: unknown, vector: object): unknown;
  getOwn(fn: unknown, key: unknown, receiver: unknown): [number, unknown];
  get(fn: unknown, key: unknown, receiver: unknown): [number, unknown];
  hasOwn(fn: unknown, key: unknown): number;
  has(fn: unknown, key: unknown): number;
  ownDescriptor(fn: unknown, key: unknown): [number, number, unknown, unknown, unknown];
  defineData(fn: unknown, key: unknown, value: unknown, flags: number): unknown;
  defineAccessor(fn: unknown, key: unknown, getter: unknown, setter: unknown, flags: number): unknown;
  defineAttributes(fn: unknown, key: unknown, flags: number): unknown;
  deleteOwn(fn: unknown, key: unknown): number;
  ownKeys(fn: unknown): object;
  writeOwn(fn: unknown, key: unknown, value: unknown): number;
  writeOwnStrict(fn: unknown, key: unknown, value: unknown): number;
  isExtensible(fn: unknown): number;
  preventExtensions(fn: unknown): number;
  objectProto(object: unknown): unknown;
  objectFlags(object: unknown): number;
  clone(fn: unknown): object;
  forge(fn: unknown, mode: number): object;
  bareMetadata(): object;
  header(fn: unknown): [number, number];
  sourceValue(): object;
  sourceCall(fn: object): number;
  createNull(): object;
  createDefault(): object;
  symbol(id: number): object;
  ordinaryDefineData(fn: unknown, key: unknown, value: unknown, flags: number): void;
  catchRethrow(fn: unknown, receiver: unknown, vector: object): unknown;
  thrown: WebAssembly.Global;
  state: WebAssembly.Global;
  realmReady: WebAssembly.Global;
  exception: WebAssembly.Tag;
  controlValue(): object;
  controlBag(): object;
  controlLength(): unknown;
  controlCall(fn: unknown, receiver: unknown, vector: object): unknown;
  controlMethod0(fn: unknown, receiver: unknown): unknown;
  controlMethod3(fn: unknown, receiver: unknown, a: unknown, b: unknown, c: unknown): unknown;
  controlGet(fn: unknown, key: unknown, receiver: unknown): [number, unknown];
  controlCatch(fn: unknown, receiver: unknown, vector: object): unknown;
  controlMode: WebAssembly.Global;
  controlEntered: WebAssembly.Global;
  controlThrown: WebAssembly.Global;
  controlReceiver: WebAssembly.Global;
  controlVector: WebAssembly.Global;
  stringMake(prototype: unknown, value: unknown): object;
  stringOwnHas(object: unknown, key: unknown): number;
  stringStoredHas(object: unknown, key: unknown): number;
  stringOwnValue(object: unknown, key: unknown): unknown;
  stringSameValue(a: unknown, b: unknown): number;
}
