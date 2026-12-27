// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createEmptyModule } from "../../src/ir/types.js";
import { PhysicalModuleReservations } from "../../src/wasm/physical/module-reservations.js";
import type { Instr } from "../../src/wasm/model/instructions.js";
import {
  declareNativeObjectLayouts,
  reserveNativeObjectLayouts,
} from "../../src/backend/wasmgc/resources/native-object-layouts.js";
import { declareNativeRealmObjectLayouts } from "../../src/backend/wasmgc/resources/native-realm-object-layouts.js";

export const ext = { kind: "externref" } as const,
  f64 = { kind: "f64" } as const,
  i32 = { kind: "i32" } as const;
export const get = (index: number): Instr => ({ op: "local.get", index });
export const as = (index: number, typeIdx: number): Instr[] => [
  get(index),
  { op: "any.convert_extern" },
  { op: "ref.cast", typeIdx },
];

export function realmLayoutFoundation(displaced = false, extensible = true) {
  const module = createEmptyModule(),
    tx = new PhysicalModuleReservations(module);
  const prefix = displaced
    ? {
        type: tx.reserveType("control:prefix:type", {
          kind: "rec",
          types: [
            { kind: "struct", name: "PrefixA", fields: [] },
            { kind: "struct", name: "PrefixB", fields: [{ name: "n", type: i32, mutable: false }] },
          ],
        }),
        global: tx.reserveGlobal("control:prefix:global", "prefix", i32, false),
        function: tx.reserveFunction("control:prefix:function", "prefix", { params: [], results: [] }),
      }
    : undefined;
  const requirements = { key: "objects", ...(extensible ? { extensible: true as const } : {}) };
  const objectPlan = declareNativeObjectLayouts(requirements);
  const objects = reserveNativeObjectLayouts(tx, requirements, objectPlan);
  const dependencies = { objects, objectPlan };
  const plan = structuredClone(
    declareNativeRealmObjectLayouts("realm-layout", objects.object.key, objects.propMap.key),
  );
  return { module, tx, prefix, requirements, objects, objectPlan, dependencies, plan };
}

export const STATE_SOURCE = `export function makeCaptured(seed: number): (value: number) => number {
  return function captured(value: number): number { return seed + value; };
}
export function makeEmpty(): (value: number) => number {
  return function empty(value: number): number { return value + 7; };
}`;
