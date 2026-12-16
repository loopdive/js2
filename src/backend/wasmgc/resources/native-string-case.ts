// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  buildCaseSimpleDefinition,
  buildCaseRangeDefinition,
  buildConstI32Array,
} from "../../../runtime/wasmgc/values/string-case-lookup.js";
import { buildStringCaseDefinition } from "../../../runtime/wasmgc/values/string-case-body.js";
import {
  UPPER_CASE_RUNS,
  LOWER_CASE_RUNS,
  UPPER_CASE_SPECIAL,
  LOWER_CASE_SPECIAL,
  ASTRAL_UPPER_CASE_RUNS,
  ASTRAL_LOWER_CASE_RUNS,
  CASED_RANGES,
  CASE_IGNORABLE_RANGES,
} from "../../../shared/contracts/standalone-case-tables.js";
import type { PhysicalModuleReservations, GlobalReservation } from "../../../wasm/physical/module-reservations.js";
import type { NativeSourceObjectDependencies } from "./native-source-objects.js";
import { nativeBuiltinFunctionRequestDependencies } from "./native-builtin-function-requests.js";

const directions = [
  {
    feature: "js.object.string-to-upper",
    runs: UPPER_CASE_RUNS,
    special: UPPER_CASE_SPECIAL,
    astral: ASTRAL_UPPER_CASE_RUNS,
  },
  {
    feature: "js.object.string-to-lower",
    runs: LOWER_CASE_RUNS,
    special: LOWER_CASE_SPECIAL,
    astral: ASTRAL_LOWER_CASE_RUNS,
  },
] as const;
const i32 = { kind: "i32" } as const;

export function reserveStringCase(
  tx: PhysicalModuleReservations,
  realmKey: string,
  deps: NativeSourceObjectDependencies,
  features: readonly string[],
) {
  const requested = directions.filter((row) => features.includes(row.feature));
  if (!requested.length) return undefined;
  const key = realmKey + ":case:";
  const array = tx.reserveType(key + "table", { kind: "array", name: "CaseTableI32", element: i32, mutable: false });
  const tableRef = { kind: "ref", typeIdx: array.typeIndex } as const;
  const strings = nativeBuiltinFunctionRequestDependencies(tx, deps.kernel.requests).strings.layout;
  const text = { kind: "ref", typeIdx: strings.anyStrTypeIdx } as const;
  const globals: { token: GlobalReservation; data: readonly number[] }[] = [];
  const table = (name: string, data: readonly number[]) => {
    const token = tx.reserveGlobal(key + name, key + name, tableRef, false);
    globals.push({ token, data });
    return token;
  };
  const lookup = (name: string) =>
    tx.reserveFunction(key + name, key + name, { params: [i32, tableRef], results: [i32] });
  const simple = lookup("simple");
  const lower = requested.some((row) => row.feature === "js.object.string-to-lower");
  const sigma = lower
    ? {
        range: lookup("range"),
        cased: table("cased", CASED_RANGES),
        ignorable: table("ignorable", CASE_IGNORABLE_RANGES),
      }
    : undefined;
  const mappings = requested.map(({ feature, runs, special, astral }) => ({
    feature,
    fn: tx.reserveFunction(key + feature, key + feature, { params: [text], results: [text] }),
    runs: table(feature + ":runs", runs),
    special: table(feature + ":special", special),
    astral: table(feature + ":astral", astral),
  }));
  return {
    array,
    strings,
    globals,
    simple,
    sigma,
    mappings,
    functions: [simple, ...(sigma ? [sigma.range] : []), ...mappings.map((m) => m.fn)],
  };
}

export function fillStringCase(
  tx: PhysicalModuleReservations,
  pack: NonNullable<ReturnType<typeof reserveStringCase>>,
  deps: NativeSourceObjectDependencies,
) {
  const { array, strings, simple, sigma } = pack;
  for (const { token, data } of pack.globals) tx.fillGlobal(token, buildConstI32Array(data, array.typeIndex));
  tx.fillFunction(simple, buildCaseSimpleDefinition(array.typeIndex));
  if (sigma) tx.fillFunction(sigma.range, buildCaseRangeDefinition(array.typeIndex));
  for (const { feature, fn, runs, special, astral } of pack.mappings) {
    const context = feature === "js.object.string-to-lower" ? sigma : undefined;
    tx.fillFunction(
      fn,
      buildStringCaseDefinition({
        strTypeIdx: strings.nativeStrTypeIdx,
        strDataTypeIdx: strings.nativeStrDataTypeIdx,
        i32ArrTypeIdx: array.typeIndex,
        simpleIdx: simple.handle,
        sigma: context && {
          inRangesIdx: context.range.handle,
          casedGlobal: tx.physicalIndex(context.cased),
          ignorableGlobal: tx.physicalIndex(context.ignorable),
        },
        runsGlobal: tx.physicalIndex(runs),
        specGlobal: tx.physicalIndex(special),
        astralGlobal: tx.physicalIndex(astral),
        flattenIdx: deps.flatten.flatten.handle,
      }),
    );
  }
}
