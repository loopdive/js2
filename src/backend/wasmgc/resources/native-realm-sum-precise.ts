// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8359) Math.sumPrecise's exact sum (`sum-precise-bodies.ts`), in `native-realm-symbols.ts`' shape: the state's
 * two types and the three contracts over them, reserved only where the program calls them.
 */
import type { OrdinaryObjectRuntimeFeature } from "../../../ir/runtime/contracts/manifest.js";
import {
  buildSumPreciseAddDefinition,
  buildSumPreciseNewDefinition,
  buildSumPreciseResultDefinition,
  createSumPrecisePartialsType,
  createSumPreciseStateType,
} from "../../../runtime/wasmgc/values/sum-precise-bodies.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";

const EXT = { kind: "externref" } as const;
const F64 = { kind: "f64" } as const;

/** The exact-sum functions a program that calls `features` needs; `undefined` where it calls none. */
export function reserveNativeRealmSumPrecise(
  tx: PhysicalModuleReservations,
  key: string,
  features: readonly OrdinaryObjectRuntimeFeature[],
) {
  if (!features.includes("js.object.sum-precise-new")) return undefined;
  const partials = tx.reserveType(`${key}:partials`, createSumPrecisePartialsType());
  const box = tx.reserveType(`${key}:state`, createSumPreciseStateType(partials.typeIndex));
  const create = tx.reserveFunction(`${key}:new`, "__sum_precise_new", { params: [], results: [EXT] });
  const add = tx.reserveFunction(`${key}:add`, "__sum_precise_add", { params: [EXT, F64], results: [] });
  const result = tx.reserveFunction(`${key}:result`, "__sum_precise_result", { params: [EXT], results: [F64] });
  function fill(): void {
    const types = { partials: partials.typeIndex, box: box.typeIndex };
    tx.fillFunction(create, buildSumPreciseNewDefinition(types));
    tx.fillFunction(add, buildSumPreciseAddDefinition(types));
    tx.fillFunction(result, buildSumPreciseResultDefinition(types));
  }
  return Object.freeze({
    create,
    add,
    result,
    functions: Object.freeze([create, add, result]),
    types: Object.freeze([partials, box]),
    fill,
  });
}

/** Where the program calls Math.sumPrecise: its exact sum. */
export interface SumPreciseDependencies {
  readonly sumPrecise?: NonNullable<ReturnType<typeof reserveNativeRealmSumPrecise>>;
}

const row = (name: "create" | "add" | "result") => ({
  binds: ({ sumPrecise }: SumPreciseDependencies) => {
    if (!sumPrecise) throw new Error("native realm sum: missing exact sum");
    return sumPrecise[name];
  },
});
/** The rows of the exact sum's contracts. */
export const SUM_PRECISE_ROWS = {
  "js.object.sum-precise-new": row("create"),
  "js.object.sum-precise-add": row("add"),
  "js.object.sum-precise-result": row("result"),
} as const;
