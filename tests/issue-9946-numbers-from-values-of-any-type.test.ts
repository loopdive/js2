// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9946) A numeric operator over values that may be of any type gives a number, also for a variable that adds it up.
import { describe, expect, it } from "vitest";
import { foundTypes } from "../src/ir/functions/found-types.js";
import { ts } from "../src/ts-api.js";
import { buildNumberProgram, expectedNumber, numberProgramSource, seen } from "./helpers/number-programs.js";

/** Expressions over `a` and `b`; `i` counts passes and `y` is a variable of the loop. */
const NUMBERS = {
  "a difference": "a - b",
  "a sum of two": "(a - b) + a * b",
  "one or the other": "(a - b || a * b)",
  "one of two": "(i > 1 ? a * b : a * 2)",
  "what is assigned": "(y = a - b)",
  "what comes last": "(y++, a - b)",
  "a compound assignment": "(y -= a - b)",
  "a step": "a++",
  "one operand": "-a + ~b",
  bits: "((a << 1) | b) + (a >>> 1)",
} as const;

const loop = (value: string) =>
  `let s = 0; for (let i = 0; i < 4; i++) { let y = b; s = s + ${value}; s = s + y * 1; }`;

/** What `a` and `b` are. */
const OPERANDS = {
  "parsed JSON": [`const v = JSON.parse("[7,3]");`, "v[0]", "v[1]"],
  dates: [``, "new Date(9)", "new Date(4)"],
  "objects of the program": [`const v = [1, { valueOf() { return 3; } }, [5], null];`, "v[1]", "v[2]"],
  "values beside a BigInt": [`const v = [6n, { valueOf() { return 5; } }, "3"];`, "v[1]", "v[2]"],
} as const;

describe.each(["wasmgc", "linear"] as const)("what adds up on %s", (backend) => {
  it.each(Object.entries(OPERANDS))("%s", async (_name, [module, first, second]) => {
    const values = Object.values(NUMBERS);
    const functions = values.map((value, at) => `function f${at}(a, b) { ${loop(value)} return s; }`);
    const calls = values.map((_, at) => `out.push(f${at}(${first}, ${second}));`);
    const source = numberProgramSource(seen(`${module}\n${functions.join("\n")}`, calls.join("\n")));
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });

  it("a variable of the module", async () => {
    const module = `const v = JSON.parse("[7,3]"); let s = 0; for (let i = 0; i < 2; i++) s = s + v[i] * v[i];`;
    const source = numberProgramSource(seen(module, `out.push(s);`));
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });

  it("BigInts that objects convert to", async () => {
    const module = `const o = { valueOf() { return 5n; } };`;
    const source = numberProgramSource(
      seen(
        module,
        `let s = 1n; for (let i = 0; i < 3; i++) s = s + o * o; let t = 1n; t = t + -o; out.push(s, typeof s, t);`,
      ),
    );
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });
});

it.each([
  ...Object.values(NUMBERS).map((value) => [value, "number"] as const),
  ["a", undefined],
  ["a + b", undefined],
  ["(a || a - b)", undefined],
  ["(i ? a : a - b)", undefined],
  ["(a - b, a)", undefined],
])("%s is of type %s where the flow finds nothing", (text, type) => {
  const source = ts.createSourceFile("main.js", `s = ${text};`, ts.ScriptTarget.Latest, true);
  const statement = source.statements[0] as ts.ExpressionStatement;
  expect(foundTypes(undefined).ofValue((statement.expression as ts.BinaryExpression).right)).toBe(type);
});
