// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createEmptyModule } from "../../src/ir/types.js";
import type { ValType } from "../../src/wasm/model/instructions.js";
import { PhysicalModuleReservations } from "../../src/wasm/physical/module-reservations.js";
import {
  declareNativeObjectLayouts,
  reserveNativeObjectLayouts,
} from "../../src/backend/wasmgc/resources/native-object-layouts.js";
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
  reserveNativeSymbolCarrierResources,
  fillNativeSymbolCarrierResources,
} from "../../src/backend/wasmgc/resources/native-symbol-carrier.js";
import { declareNativeObjectLookupResources } from "../../src/backend/wasmgc/resources/native-object-access-declarations.js";
import {
  reserveNativeObjectLookupResources,
  fillNativeObjectLookupResources,
} from "../../src/backend/wasmgc/resources/native-object-access.js";
import {
  declareNativeObjectStorageResources,
  reserveNativeObjectStorageResources,
} from "../../src/backend/wasmgc/resources/native-object-storage.js";

const extern: ValType = { kind: "externref" },
  i32: ValType = { kind: "i32" },
  f64: ValType = { kind: "f64" };
export function objectStorageFixture(offset = false) {
  const module = createEmptyModule(),
    tx = new PhysicalModuleReservations(module);
  if (offset) {
    tx.reserveType("prefix:type", { kind: "struct", name: "Prefix", fields: [] });
    tx.reserveFunctionImport("prefix:function", "prefix", "unused", { params: [], results: [] });
    tx.reserveGlobalImport("prefix:global", "prefix", "number", i32, false);
  }
  // Explicit controls for detached descriptor/SameValue recipes, not issued provider authority.
  const control = Object.fromEntries(
    [
      ["isNumber", [extern], [i32]],
      ["isBoolean", [extern], [i32]],
      ["isBigInt", [extern], [i32]],
      ["number", [extern], [f64]],
      ["boolean", [extern], [i32]],
      ["bigint", [extern], [{ kind: "i64" }]],
      ["message", [i32], [extern]],
      ["error", [extern], [extern]],
      ["method0", [extern, extern], [extern]],
    ].map(([name, params, results]) => [
      name,
      tx.reserveFunctionImport("control:" + name, "control", name as string, {
        params: params as ValType[],
        results: results as ValType[],
      }),
    ]),
  );
  const strings = reserveNativeStringLiteralResources(tx, {
    key: "strings",
    utf8Storage: offset,
    literals: [
      { value: "", encoding: "wtf16" },
      ...Array.from({ length: 20 }, (_, i) => ({ value: "k" + i, encoding: "wtf16" as const })),
    ],
  });
  const flatten = reserveNativeStringFlattenResources(tx, "flatten", strings);
  const equality = reserveNativeStringEqualityResources(tx, "equality", flatten, true);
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
  const dependencies = { lookup, lookupDependencies };
  const plan = declareNativeObjectStorageResources("storage", layouts.object.key);
  const pack = reserveNativeObjectStorageResources(tx, "storage", dependencies, plan);
  return {
    module,
    tx,
    control,
    strings,
    flatten,
    equality,
    symbols,
    layouts,
    lookup,
    lookupDependencies,
    dependencies,
    plan,
    pack,
  };
}
export function fillStorageDependencies(f: ReturnType<typeof objectStorageFixture>) {
  fillNativeStringLiteralResources(f.tx, f.strings);
  fillNativeStringFlattenResources(f.tx, f.flatten);
  fillNativeStringEqualityResources(f.tx, f.equality);
  fillNativeSymbolCarrierResources(f.tx, f.symbols);
  fillNativeObjectLookupResources(f.tx, f.lookup);
}
export interface ObjectWriteRuntime {
  createDefault(): object;
  createNull(): object;
  createWithPrototype(proto: object | null): object;
  insert(object: object, key: object, value: unknown, flags: number, seq: number): void;
  grow(object: object): void;
  data(object: object, key: object, value: unknown, flags: number): object;
  accessor(object: object, key: object, get: unknown, set: unknown, flags: number): object;
  has(object: object, key: object): number;
  get(object: object, key: object, receiver: unknown): [number, unknown];
  entry(object: object, key: object): [number, number, unknown, unknown, unknown];
  hash(key: object): number;
  stringSlotHint(key: object): number;
  entryRef(object: object, key: object): object;
  tableRef(object: object): object;
  stats(object: object): [number, number, number, number, number];
  flags(object: object, flags: number): void;
  tombstone(object: object, key: object): void;
  key(index: number): object;
  symbol(id: number): object;
  undefinedValue(): object;
  sameValue(a: unknown, b: unknown): number;
  closure(): object;
  invokeClosure(value: object): number;
}
