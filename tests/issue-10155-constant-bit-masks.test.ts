// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10155) `&` and `|` of two constant words answer a word, those of two booleans a boolean. */
import { describe, expect, it } from "vitest";
import { foldOperator } from "../src/ir/analysis/operator-results.js";
import { asValueId, irVal, type IrConst } from "../src/ir/nodes.js";
import { type Backend, buildNumberProgram, expectedNumber } from "./helpers/number-programs.js";

const word = (value: number): IrConst => ({ kind: "i32", value });
const bool = (value: boolean): IrConst => ({ kind: "bool", value });

function fold(op: "i32.and" | "i32.or", ...operands: [IrConst, IrConst]): IrConst | null {
  const [lhs, rhs] = [asValueId(0), asValueId(1)];
  const resultType = irVal({ kind: "i32" });
  return foldOperator(
    { kind: "binary", op, lhs, rhs, result: asValueId(2), resultType },
    (operand) => operands[operand],
  );
}

it("folds words bit by bit and booleans to a boolean", () => {
  expect(fold("i32.or", word(259), word(512))).toEqual(word(771));
  expect(fold("i32.or", word(-2147483648), word(1))).toEqual(word(-2147483647));
  expect(fold("i32.and", word(6), word(3))).toEqual(word(2));
  expect(fold("i32.and", word(2), word(1))).toEqual(word(0));
  expect(fold("i32.and", word(2), bool(true))).toEqual(word(0));
  expect(fold("i32.or", bool(false), bool(true))).toEqual(bool(true));
  expect(fold("i32.and", bool(false), bool(true))).toEqual(bool(false));
});

/** The search is a method of a prototype that other code can reach, so `this` has no proven type. */
const PROGRAM = (mask: string) => `
  const NAMED = 256;
  function Stack() { this.items = []; }
  Stack.prototype.find = function () {
    for (var i = this.items.length - 1; ; i--) { var entry = this.items[i]; if (entry.bits & (${mask})) return entry; }
  };
  globalThis.Stack = Stack;
  const stack = new Stack();
  for (const bits of [256, 512, 1024, 1, 0]) stack.items.push({ bits, at: bits + 1 });
  export function run() { return stack.find().at; }`;

describe.each<Backend>(["wasmgc", "linear"])("a backward search for bits (%s)", (backend) => {
  it.each(["256 | 512", "NAMED | 512", "4 | 256 | 512", "512"])("%s", async (mask) => {
    const source = PROGRAM(mask);
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });
});
