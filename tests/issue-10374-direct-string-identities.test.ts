// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { definitionsOf } from "../src/ir/analysis/value-ranges.js";
import { asBlockId, asValueId, irVal, type IrFunction } from "../src/ir/nodes.js";
import { irUnitFuncRef } from "../src/ir/callable-bindings.js";
import { readSlot, writeSlot } from "../src/ir/core/statements.js";
import { intrinsicOf } from "../src/ir/passes/new-values.js";
import { withStringGuards } from "../src/ir/passes/string-identity.js";
import { fitsValueBudget } from "../src/ir/passes/copy-function.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { buildNumberProgram, expectedNumber } from "./helpers/number-programs.js";

const accumulate = `
        const word = text(arguments[i]);
        hash = hash*17 + word.length + (word === "xy" ? 9 : 0);`;

function folding(body: string, step = "", arrayTest = "Array.isArray(value)") {
  return `
    let calls = 0;
    function readItem(){ calls++; return "x"; }
    function text(value) {
      let result = "";
      if (typeof value === "string" || typeof value === "number") {
        result += value;
        ${step}
      } else if (typeof value === "object" && ${arrayTest}) {
        for (let i=0; i<value.length; i++) result += text(value[i]);
      } else if (value) result += value;
      return result;
    }
    function fold() {
      let hash = 0;
      for (let i = 0; i < arguments.length; i++) {
        ${body}
      }
      return hash;
    }`;
}

function program(first: string, last: string, step = "", abrupt = false, body = accumulate) {
  return `${folding(body, step)}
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

const shortCircuit = `
        var input, word;
        if ((input = arguments[i]) && (word = text(input))) hash = hash*17 + word.length;`;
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
  it.each([
    ["same argument", "input", true, undefined],
    ["same argument with a string version", "input", true, "value"],
    ["different and sometimes missing argument", "arguments[i+1]", false, undefined],
  ] as const)(
    "uses the truth of a string choice only for the %s",
    async (_, arg, eliminated, arrayTest) => {
      const source = `${folding(
        `
          var input, word;
          if ((input = arguments[i]) && (word = text(${arg}))) hash = hash*17 + word.length;
          if (input && word === "") hash += 7;
        `,
        "",
        arrayTest,
      )}
        export function run() { return fold(${words}) * 1000 + fold("", "end"); }`;
      const { ir } = finalIr("choices.js", source, backend);
      const copy = ir.functions.find((fn) => fn.name === "fold$args2")!;
      const calls = functionContents(copy)
        .ofKind("call")
        .filter((op) => op.target.name.startsWith("text"));
      expect(calls.length).toBe(eliminated ? 0 : 1);
      expect(guarded(copy)).toBe(!eliminated);
      expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
    },
    90000,
  );

  it("preserves effects in the simplified string version", async () => {
    const source = `${folding(shortCircuit, "calls++;", "value")}
      export function run() { return fold(${words}) * 100 + calls; }`;
    expect(expectedNumber(source)).toBe(3602);
    expect((await buildNumberProgram(source, backend)).value).toBe(3602);
  }, 90000);

  it("keeps the guard when a second caller passes an object", async () => {
    const source = `${folding(shortCircuit)}
      function convert() { calls++; return "object"; }
      function other(obj) { return fold("x", obj); }
      export function run() {
        const a = fold(${words});
        return a*10000 + other({valueOf:convert})*100 + calls;
      }`;
    const { ir } = finalIr("callers.js", source, backend);
    const copy = ir.functions.find((fn) => fn.name === "fold$args2")!;
    const callers = ir.functions.filter((fn) =>
      functionContents(fn)
        .ofKind("call")
        .some((op) => op.target.name === copy.name),
    );
    expect(callers.length).toBeGreaterThanOrEqual(2);
    expect(guarded(copy)).toBe(true);
    expect(expectedNumber(source)).toBe(362301);
    expect((await buildNumberProgram(source, backend)).value).toBe(362301);
  }, 90000);

  it.each([
    ['"x", []', false],
    ['"x", ""', true],
    ['"x", 0', false],
  ] as const)(
    "reuses the short-circuit test with %s and abrupt conversion %s",
    async (last, abrupt) => {
      const source = program(words, last, "", abrupt, shortCircuit);
      const { ir } = finalIr("truth.js", source, backend);
      const copy = ir.functions.find((fn) => fn.name === "fold$args2")!;
      const defs = definitionsOf(copy);
      expect(
        functionContents(copy)
          .ofKind("if.stmt")
          .some((choice) => {
            const first = defs.get(choice.cond);
            return (
              first?.kind === "intrinsic" &&
              first.id === "js.value.to_boolean" &&
              choice.then.some(
                (i) => i.kind === "intrinsic" && i.id === "js.value.is_string" && i.args[0] === first.args[0],
              )
            );
          }),
      ).toBe(true);
      expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
    },
    90000,
  );

  it("preserves a short-circuit result also used as a value", async () => {
    const source = program(
      words,
      '0, ""',
      "",
      false,
      `
        const value = arguments[i];
        const selected = value && text(value);
        hash = hash*17 + (selected ? selected.length : selected === 0 ? 9 : 1);
    `,
    );
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  }, 90000);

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

// A call with a carrier result can return the argument itself on a hit.
// Keep both uses observable, the converted result and the assigned value.
it("projects the conversion through the assignment and tests only the miss", () => {
  const identities = createTestIrFunctionIdentityFactory("issue-10376");
  const callee = identities.next("text");
  const type = irVal({ kind: "externref" });
  const x = asValueId(0),
    tested = asValueId(1),
    value = asValueId(2),
    joined = asValueId(3),
    answer = asValueId(4),
    saved = asValueId(5);
  const first = intrinsicOf("js.value.to_boolean", x, tested, {});
  const branch = withStringGuards(
    {
      ...identities.next("caller"),
      params: [{ name: "x", value: x, type }],
      slots: [{ index: 0, name: "saved", type: { kind: "externref" } }],
      resultTypes: [first.resultType!, type],
      exported: false,
      valueCount: 6,
      blocks: [
        {
          id: asBlockId(0),
          blockArgs: [],
          blockArgTypes: [],
          instrs: [
            writeSlot(0, x),
            first,
            {
              kind: "if",
              cond: tested,
              then: [
                { kind: "call", target: irUnitFuncRef(callee), args: [x], result: value, resultType: type },
                writeSlot(0, value),
              ],
              thenValue: value,
              else: [],
              elseValue: x,
              result: joined,
              resultType: type,
            },
            intrinsicOf("js.value.to_boolean", joined, answer, {}),
            readSlot(0, saved, type),
          ],
          terminator: { kind: "return", values: [answer, saved] },
        },
      ],
    },
    new Set([callee.unitId]),
  );
  const defs = definitionsOf(branch);
  const outer = defs.get(joined);
  const inner = defs.get(value);
  expect(outer).toMatchObject({ kind: "if", cond: tested, thenValue: value, elseValue: tested });
  expect(inner).toMatchObject({ kind: "if", thenValue: tested, then: [{ kind: "slot.write", value: x }] });
  if (inner?.kind !== "if") throw new Error("Missing guard");
  const result = inner.else[0]!.result;
  expect(inner.else).toMatchObject([
    { kind: "call", args: [x] },
    { kind: "slot.write", value: result },
    { kind: "intrinsic", id: "js.value.to_boolean", args: [result], result: inner.elseValue },
  ]);
});
