// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9140) The linear search in a realm, which finishes a RegExp search whose backtracking attempt exhausted its step
 * budget: the functions of `regexp-linear-search-bodies.ts`, reserved from their signatures beside the VM they serve.
 */
import {
  REGEXP_LINEAR_FUNCTIONS,
  regExpLinearBodies,
  regExpLinearSignatures,
  type RegExpLinearFunction,
  type RegExpLinearOperands,
} from "../../../runtime/wasmgc/values/regexp-linear-search-bodies.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";

export function reserveNativeRegExpLinearSearch(
  tx: PhysicalModuleReservations,
  key: string,
  types: { readonly words: TypeReservation; readonly stringData: TypeReservation; readonly frames: TypeReservation },
) {
  const ref = ({ typeIndex }: TypeReservation) => ({ kind: "ref", typeIdx: typeIndex }) as const;
  const signatures = regExpLinearSignatures({
    i32Array: ref(types.words),
    stringData: ref(types.stringData),
    frames: ref(types.frames),
  });
  const reserve = (name: RegExpLinearFunction) =>
    tx.reserveFunction(`${key}:${name}`, REGEXP_LINEAR_FUNCTIONS[name], signatures[name]);
  const functions = {
    safe: reserve("safe"),
    assert: reserve("assert"),
    unit: reserve("unit"),
    add: reserve("add"),
    search: reserve("search"),
  };

  function fill(operands: RegExpLinearOperands): void {
    const { assert, unit, add } = functions;
    const bodies = regExpLinearBodies(operands, {
      assert: assert.handle,
      unit: unit.handle,
      add: add.handle,
    });
    for (const name of Object.keys(functions) as RegExpLinearFunction[]) tx.fillFunction(functions[name], bodies[name]);
  }

  return Object.freeze({ safe: functions.safe, search: functions.search, functions: Object.values(functions), fill });
}
