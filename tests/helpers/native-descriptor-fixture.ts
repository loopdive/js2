// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createEmptyModule } from "../../src/ir/types.js";
import { PhysicalModuleReservations } from "../../src/wasm/physical/module-reservations.js";
import type { ValType } from "../../src/wasm/model/instructions.js";
import { prepareWholeIrProgram } from "../../src/ir/prepared-program/program-preparation.js";
import { encodePreparedIrProgram, decodePreparedIrProgram } from "../../src/ir/prepared-program/program-codec.js";
import { sourceInput } from "./typed-program-fixtures.js";
import { type BigIntOperand } from "./native-bigint-carrier-fixture.js";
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
import { reserveNativeClosureResources } from "../../src/backend/wasmgc/resources/native-closures.js";
import {
  NATIVE_OBJECT_DESCRIPTOR_LITERALS,
  declareNativeObjectDescriptorResources,
  reserveNativeObjectDescriptorResources,
  fillNativeObjectDescriptorResources,
  requireCompletedNativeObjectDescriptors,
} from "../../src/backend/wasmgc/resources/native-object-descriptors.js";

export const GETTER_SOURCE =
  "export function run() {const object = {get value() {return 7;}, set value(value: number) {}}; return object.value;}";
let cached: ReturnType<typeof sourceProgram> | undefined;
function sourceProgram() {
  const policy = {
    backend: "wasmgc",
    target: "standalone",
    numberBoundary: { box: "unsupported", unbox: "native" },
    stringConst: { storage: "native" },
  } as const;
  const result = prepareWholeIrProgram({
    ...sourceInput({ "./entry.ts": GETTER_SOURCE }),
    policy,
    runtimePolicies: [policy],
    nativeStringValueProjection: "standalone-native",
  });
  if (result.kind !== "prepared") throw Error(JSON.stringify(result));
  return result.program;
}
export function descriptorSource(decoded = false) {
  const original = (cached ??= sourceProgram());
  const program = decoded ? decodePreparedIrProgram(encodePreparedIrProgram(original)) : original;
  return { program, projection: program.runtime[0]! };
}
const ext: ValType = { kind: "externref" },
  i32: ValType = { kind: "i32" },
  f64: ValType = { kind: "f64" };
export function descriptorFixture(offset = false) {
  const { program, projection } = descriptorSource();
  const access = deriveNativeObjectAccessRequirements(program, projection);
  const valuePlan = deriveNativeValueResourcePlan(program, projection, "native-string");
  const module = createEmptyModule(),
    tx = new PhysicalModuleReservations(module);
  if (offset) {
    tx.reserveType("prefix:type", { kind: "struct", name: "Prefix", fields: [] });
    const prefix = tx.reserveFunction("prefix:function", "prefix", { params: [], results: [] });
    const global = tx.reserveGlobal("prefix:global", "prefix", i32, false);
    // Filled only after the shared freeze; no external imports or providers.
    prefixTokens.set(tx, { prefix, global });
  }
  const texts = [...new Set(["", "TypeError", "value", "other", "missing", ...NATIVE_OBJECT_DESCRIPTOR_LITERALS])];
  const strings = reserveNativeStringLiteralResources(tx, {
    key: "strings",
    utf8Storage: offset,
    literals: texts.map((value) => ({ value, encoding: "wtf16" as const })),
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
  const layoutRequirements = { key: "objects" },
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
  const closures = reserveNativeClosureResources(tx, {
    startingClosureCounter: 0,
    referenceTypes: [],
    requests: [{ kind: "signature", id: "getter", params: [], results: [f64], allocationMode: "ordinary" }],
  });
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
  const exception = tx.reserveTag("exception", { params: [ext], results: [] }, { kind: "defined", name: "exception" });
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
    exception,
  };
}
const prefixTokens = new WeakMap<
  PhysicalModuleReservations,
  {
    prefix: ReturnType<PhysicalModuleReservations["reserveFunction"]>;
    global: ReturnType<PhysicalModuleReservations["reserveGlobal"]>;
  }
>();
export function fillDescriptorDependencies(f: ReturnType<typeof descriptorFixture>) {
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
export function completeDescriptorFixture(f: ReturnType<typeof descriptorFixture>) {
  f.tx.freezeReservations();
  fillDescriptorDependencies(f);
  fillNativeObjectDescriptorResources(f.tx, f.pack, f.exception);
  requireCompletedNativeObjectDescriptors(f.tx, f.pack, f.dependencies);
}

export interface DescriptorRuntime extends Record<BigIntOperand, () => object> {
  create(): object;
  createDefault(): object;
  key(): object;
  other(): object;
  missing(): object;
  undefinedValue(): object;
  boxNumber(value: number): unknown;
  unboxNumber(value: unknown): number;
  boxBoolean(value: number): object;
  boxBigInt(value: bigint): object;
  readBigInt(value: unknown): bigint;
  isBigInt(value: unknown): number;
  sameValue(a: unknown, b: unknown): number;
  defineData(object: unknown, key: unknown, value: unknown, flags: number): void;
  defineAccessor(object: unknown, key: unknown, getter: unknown, setter: unknown, flags: number): void;
  defineAttributes(object: unknown, key: unknown, flags: number): void;
  entry(object: unknown, key: unknown): [number, unknown, unknown, unknown];
  has(object: unknown, key: unknown): number;
  objectFlags(object: unknown, flags: number): void;
  closure(): object;
  closureValue(value: unknown): number;
  exception: WebAssembly.Tag;
}
