// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8748 — the runtime demands of a function are read in one walk over its instructions.
import { describe, expect, it } from "vitest";
import {
  FUNCTION_PROTOTYPE_CALL_HELPER,
  IR_STRING_COMPARE_FN,
  NATIVE_CHARCODEAT_FN,
} from "../src/ir/core/runtime-symbols.js";
import { IR_ASYNC_CONSOLE_LOG_STRING_FN, IR_ASYNC_STRING_CONCAT_5_FN } from "../src/ir/core/async-callables.js";
import type { IrFunction } from "../src/ir/core/nodes.js";
import * as demands from "../src/ir/program/runtime-demands.js";

const call = (kind: "intrinsic" | "runtime", symbol: string) => ({
  kind: "call",
  target: { binding: { kind, symbol } },
});

/** One row per answer: the instructions that raise it, and its value for them and for none of them. */
const rows = [
  ["stringCompareDemand", [call("intrinsic", IR_STRING_COMPARE_FN)], true, false],
  ["stringEqDemand", [{ kind: "string.eq" }], true, false],
  ["stringLenDemand", [{ kind: "string.len" }], true, false],
  [
    "stringConcatDemand",
    [{ kind: "string.concat", concatMode: "owned-append" }, { kind: "string.concat" }],
    { immutable: true, owned: true },
    { immutable: false, owned: false },
  ],
  ["stringCharCodeAtDemand", [call("intrinsic", NATIVE_CHARCODEAT_FN)], true, false],
  ["stringCharCodeAtDemand", [{ kind: "string.char_code_at" }], true, false],
  ["stringConcatManyDemand", [call("intrinsic", IR_ASYNC_STRING_CONCAT_5_FN)], { arities: [5] }, { arities: [] }],
  ...[
    { kind: "string.const", value: "\ud800" },
    { kind: "extern.regex", pattern: "\ud800", flags: "g" },
    { kind: "extern.regex", pattern: "a", flags: "\ud800" },
  ].map(
    (literal) =>
      ["stringConstDemand", [literal], { literal: true, utf16: true }, { literal: false, utf16: false }] as const,
  ),
  [
    "hostCallbackWrapDemand",
    [{ kind: "closure.new", hostOneShot: true }],
    { host: true, nativeDispatch: false },
    { host: false, nativeDispatch: false },
  ],
  ["functionPrototypeCallDemand", [call("runtime", FUNCTION_PROTOTYPE_CALL_HELPER)], true, false],
] as const;

/** The parts of a function the demands read: instructions of a block, nested in one, or of an async state. */
const places: Record<string, (body: readonly unknown[]) => IrFunction> = {
  "a block": (body) => functionOf({ blocks: [{ instrs: body }] }),
  "a nested buffer": (body) => functionOf({ blocks: [{ instrs: [{ kind: "if.stmt", then: [], else: body }] }] }),
  "an async state": (body) => functionOf({ blocks: [], asyncPlan: { states: [{ id: 0, body }] } }),
};
const functionOf = (parts: object) => ({ funcKind: "normal", ...parts }) as unknown as IrFunction;

describe.each(Object.entries(places))("#8748 — runtime demands of %s", (_place, functionWith) => {
  it.each(rows)("%s: from its instructions and not from others", (name, body, raised, absent) => {
    const others = rows.filter((row) => row[0] !== name).flatMap((row) => [...row[1]]);
    expect(demands.irProgramRuntimeDemands(functionWith(body))[name]).toEqual(raised);
    expect(demands.irProgramRuntimeDemands(functionWith(others))[name]).toEqual(absent);
  });
});

it("#8748 — a call that is not bound to an intrinsic raises no string demand", () => {
  const symbols = [
    IR_STRING_COMPARE_FN,
    NATIVE_CHARCODEAT_FN,
    IR_ASYNC_STRING_CONCAT_5_FN,
    IR_ASYNC_CONSOLE_LOG_STRING_FN,
  ];
  const fn = places["a block"]!(symbols.map((symbol) => call("runtime", symbol)));
  expect(demands.irProgramRuntimeDemands(fn)).toEqual(demands.irProgramRuntimeDemands(places["a block"]!([])));
  expect(demands.irNativeStringDemands([fn]).stdoutAppend).toBe(false);
});

it("#8748 — the native string demands of several functions", () => {
  const bodies = [
    [{ kind: "string.const", value: "a" }, { kind: "string.eq" }],
    [{ kind: "string.len" }, { kind: "string.concat" }],
    [call("intrinsic", IR_ASYNC_CONSOLE_LOG_STRING_FN)],
  ];
  expect(demands.irNativeStringDemands(bodies.map(places["a block"]!))).toEqual({
    constant: { literal: true, utf16: false },
    concatMany: { arities: [] },
    eq: true,
    len: true,
    concat: { immutable: true, owned: false },
    stdoutAppend: true,
  });
});

it("#8748 — a function's demands take one walk", () => {
  const body = rows.flatMap((row) => [...row[1]]);
  let walks = 0;
  const values = body[Symbol.iterator].bind(body);
  Object.defineProperty(body, Symbol.iterator, {
    value() {
      walks++;
      return values();
    },
  });
  demands.irProgramRuntimeDemands(places["a block"]!(body));
  expect(walks).toBe(1);
});

it("shares an immutable answer for empty bodies and still reads later blocks and async states", () => {
  const empty = demands.irProgramRuntimeDemands(places["a block"]!([]));
  const two = functionOf({ blocks: [{ instrs: [] }, { instrs: [] }] });
  expect(demands.irProgramRuntimeDemands(two)).toBe(empty);
  expect(Object.isFrozen(empty)).toBe(true);
  for (const field of Object.values(empty)) expect(Object.isFrozen(field)).toBe(true);
  expect(Object.isFrozen(empty.stringConcatManyDemand.arities)).toBe(true);
  const body = [{ kind: "string.len" }];
  const other = functionOf({ blocks: [{ instrs: [] }, { instrs: body }] });
  expect(demands.irProgramRuntimeDemands(other).stringLenDemand).toBe(true);
  expect(demands.irProgramRuntimeDemands(places["an async state"]!(body)).stringLenDemand).toBe(true);
  expect(empty.stringLenDemand).toBe(false);
});
