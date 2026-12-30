// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9792 — a site reads the usual typed array elements without a call; one function reads those of every type.
// What every kind of array, key and value answers is tests/issue-9058-typed-array-elements-at-the-site.test.ts.
import { expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction, watFunctionNames } from "./helpers/wat-functions.js";

it("shares the arms of every element type between the accesses of one element", async () => {
  // Called with one kind of array only, `copy` is compiled for it and asks no shared function.
  const source = `function copy(o, i) { o[i] = o[i + 1]; }
copy(new Uint8Array(2), 0); copy([1, 2], 0); var out = "";`;
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const names = watFunctionNames(result.wat!);
  const body = (end: string) => watFunction(result.wat!, names.find((name) => name.endsWith(end))!);
  const calls = (end: string) => [...body(end).matchAll(/\bcall (\d+)/g)].map((call) => names[Number(call[1])]!);
  const bytes = (end: string) => body(end).match(/array\.get_u/g)!.length;

  expect(calls("typed-array-read-number")).toEqual(["__realm_buffer_typed-array-element-read"]);
  expect(calls("typed-array-write-number")).toEqual(["__realm_buffer_typed-array-number-write"]);
  expect(calls("typed-array-set")).toEqual(["__realm_buffer_typed-array-number-write"]);
  expect(calls("typed-array-element-get")[0]).toBe("__realm_buffer_typed-array-element-read");
  // Bytes read: Uint8, Int32, Uint32 and Float64 at the site; all ten Number types in the shared function.
  expect(bytes("typed-array-read-number")).toBe(1 + 4 + 4 + 8);
  // The byte bound suffices for Uint8. Only wider or unselected arms need to shift the length.
  expect(body("typed-array-read-number").split("array.get_u")[0]).not.toContain("i32.shr_u");
  // The Float16 decoder uses its two bytes twice, for the magnitude and for the exponent test.
  expect(bytes("typed-array-element-read")).toBe(3 * 1 + 2 * 2 + 3 * 4 + 8 + 2 * 2);
}, 300_000);
