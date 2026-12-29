// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { definitionsOf } from "../src/ir/analysis/value-ranges.js";
import { asBlockId, asValueId, irVal, type IrFunction } from "../src/ir/nodes.js";
import { fitsValueBudget } from "../src/ir/passes/copy-function.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { buildNumberProgram, expectedNumber } from "./helpers/number-programs.js";

function program(first: string, last: string, step = "", abrupt = false) {
  return `
    let calls = 0;
    function readItem(){ calls++; return "x"; }
    function text(value) {
      let result = "";
      if (typeof value === "string" || typeof value === "number") {
        result += value;
        ${step}
      } else if (typeof value === "object" && Array.isArray(value)) {
        for (let i=0; i<value.length; i++) result += text(value[i]);
      } else if (value) result += value;
      return result;
    }
    function fold() {
      let hash = 0;
      for (let i = 0; i < arguments.length; i++) {
        const word = text(arguments[i]);
        hash = hash*17 + word.length + (word === "xy" ? 9 : 0);
      }
      return hash;
    }
    function convert() { calls++; ${abrupt ? "throw 9;" : 'return "object";'} }
    export function run() {
      const obj = {valueOf:convert};
      const a = fold(${first});
      let b = 0;
      try { b = fold(["x","y"], obj); } catch (e) { b = +e; }
      ${
        abrupt
          ? `
        const row = Object.defineProperty([0, [obj]], 0, {get:readItem});
        try { b += fold(row, 1); } catch (e) { b += 10 * e; }
      `
          : ""
      }
      const c = fold(${last});
      return ((a*1000 + b)*1000 + c)*100 + calls;
    }`;
}

// A direct call survives only on the miss of a test of that exact operand.
function guarded(fn: IrFunction) {
  const defs = definitionsOf(fn);
  return functionContents(fn)
    .ofKind("if")
    .some((op) => {
      const test = defs.get(op.cond);
      const miss = defs.get(op.elseValue);
      if (
        test?.kind !== "intrinsic" ||
        test.id !== "js.value.is_string" ||
        miss?.kind !== "call" ||
        miss.target.name !== "text" ||
        !op.else.includes(miss) ||
        miss.args[0] !== test.args[0]
      )
        return false;
      const hit = defs.get(op.thenValue);
      return (
        op.thenValue === test.args[0] ||
        (hit?.kind === "intrinsic" && hit.id === "js.value.as_string" && hit.args[0] === test.args[0])
      );
    });
}

const words = '"xy", "🐦"';
const numbers = "42, -3";
const cases = [
  ["text first", program(words, numbers), true, true],
  ["text last", program(numbers, words), true, true],
  ["empty strings", program('"", ""', "null, undefined"), true, true],
  ["getter and abrupt conversions at both sites", program(numbers, words, "", true), true, true],
  ["no text site", program(numbers, "0, false"), false, true],
  ["effect", program(words, numbers, 'if (typeof value === "string") calls++;'), false, false],
  ["suffix", program(words, numbers, 'result += "!";'), false, false],
] as const;

describe.each(["wasmgc", "linear"] as const)("direct string identities on %s", (backend) => {
  it.each(cases)(
    "%s",
    async (_, source, positive, recursive) => {
      const { ir } = finalIr("direct.js", source, backend);
      const versions = ir.functions.filter((fn) => fn.name.startsWith("fold") && fn.name.endsWith("$args2"));
      expect(versions).toHaveLength(1);
      const general = ir.functions.find((fn) => fn.name === "text$general");
      expect(general).toBeDefined();
      // Even if fold sees no text site, nested arrays can still contain strings.
      expect(guarded(general!)).toBe(recursive);
      expect(guarded(versions[0]!)).toBe(positive);
      expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
    },
    90000,
  );
});

it("charges for defined values, including parameters, regardless of id gaps", () => {
  const type = irVal({ kind: "f64" });
  const input = asValueId(0);
  const result = asValueId(400);
  const fn: IrFunction = {
    ...createTestIrFunctionIdentityFactory("issue-10374").next("sparse"),
    params: [{ name: "x", value: input, type }],
    resultTypes: [type],
    exported: false,
    valueCount: 401,
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [{ kind: "binary", op: "f64.add", lhs: input, rhs: input, result, resultType: type }],
        terminator: { kind: "return", values: [result] },
      },
    ],
  };
  expect(fitsValueBudget(fn, 0)).toBe(false);
  expect(fitsValueBudget(fn, 1)).toBe(false);
  expect(fitsValueBudget(fn, 2)).toBe(true);
});
