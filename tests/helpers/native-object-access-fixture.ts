// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createEmptyModule } from "../../src/ir/types.js";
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
  requireCompletedNativeObjectLookup,
} from "../../src/backend/wasmgc/resources/native-object-access.js";

export const KEY_TEXTS = ["", "own", "missing", "ab", "!ab!", "0", "\ud800", "😀", "1fuolpc", "0egfk4u", "a", "b"];
export function objectLookupFixture(offset = false, utf8 = false, withControlledGet = false) {
  const module = createEmptyModule(),
    tx = new PhysicalModuleReservations(module);
  if (offset) {
    tx.reserveType("prefix:type", { kind: "struct", name: "Prefix", fields: [] });
    tx.reserveFunctionImport("prefix:function", "prefix", "unused", { params: [], results: [] });
    tx.reserveGlobalImport("prefix:global", "prefix", "number", { kind: "i32" }, false);
  }
  // This import is a controlled pure-body operand, never a fabricated invocation pack.
  const dispatcher = withControlledGet
    ? tx.reserveFunctionImport("control:method0", "control", "method0", {
        params: [{ kind: "externref" }, { kind: "externref" }],
        results: [{ kind: "externref" }],
      })
    : undefined;
  const strings = reserveNativeStringLiteralResources(tx, {
    key: "strings",
    utf8Storage: utf8,
    literals: KEY_TEXTS.map((value) => ({ value, encoding: "wtf16" as const })),
  });
  const flatten = reserveNativeStringFlattenResources(tx, "flatten", strings);
  const equality = reserveNativeStringEqualityResources(tx, "equality", flatten, true);
  const symbols = reserveNativeSymbolCarrierResources(tx, "symbols", strings);
  const layoutRequirements = { key: "objects" },
    layoutPlan = declareNativeObjectLayouts(layoutRequirements);
  const layouts = reserveNativeObjectLayouts(tx, layoutRequirements, layoutPlan);
  const dependencies = { layouts, layoutPlan, strings, flatten, equality, symbols };
  const plan = declareNativeObjectLookupResources("reads", {
    object: layouts.object.key,
    propEntry: layouts.propEntry.key,
    nativeString: "strings:flat",
  });
  const pack = reserveNativeObjectLookupResources(tx, "reads", dependencies, plan);
  return {
    module,
    tx,
    strings,
    flatten,
    equality,
    symbols,
    layoutRequirements,
    layoutPlan,
    layouts,
    dependencies,
    plan,
    pack,
    dispatcher,
  };
}
export type ObjectLookupFixture = ReturnType<typeof objectLookupFixture>;
export function fillObjectLookupDependencies(f: ObjectLookupFixture): void {
  fillNativeStringLiteralResources(f.tx, f.strings);
  fillNativeStringFlattenResources(f.tx, f.flatten);
  fillNativeStringEqualityResources(f.tx, f.equality);
  fillNativeSymbolCarrierResources(f.tx, f.symbols);
}
export function completeObjectLookupFixture(f: ObjectLookupFixture): void {
  f.tx.freezeReservations();
  fillObjectLookupDependencies(f);
  fillNativeObjectLookupResources(f.tx, f.pack);
  requireCompletedNativeObjectLookup(f.tx, f.pack, f.dependencies);
}

export interface ObjectLookupRuntime {
  make(proto: object | null, flags: number): object;
  putAt(object: object, key: object, value: unknown, flags: number, getter: unknown, slot: number): void;
  setProto(object: object, proto: object | null): void;
  setFlags(object: object, flags: number): void;
  hash(key: object): number;
  has(object: object, key: object): number;
  get(object: object, key: object, receiver: unknown): [number, unknown];
  undefinedValue(): object;
  key(index: number): object;
  flatAB(): object;
  sliceAB(): object;
  ropeAB(): object;
  symbol(id: number): object;
}
