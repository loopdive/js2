// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3521 free functions answer as in Node", () => {
  itAnswersAsNode([
    [
      "the length of a literal",
      `export function literalLength(): number { return "abc".length; }`,
      { literalLength: [] },
    ],
    [
      "concatenation, equality and characters",
      `export function concatEquals(): boolean { return "a" + "b" === "ab"; }
export function characterCode(): number { return "abc".charAt(1).charCodeAt(0); }`,
      { concatEquals: [], characterCode: [] },
    ],
    [
      "iteration of a string by code points",
      `export function countCodePoints(): number {
        let count = 0;
        for (const value of "A💩B") count += 1;
        return count;
      }`,
      { countCodePoints: [] },
    ],
    [
      "a string that grows in a loop",
      `export function builderLength(count: number): number {
  let value = "";
  for (let index = 0; index < count; index++) value += "ab";
  return value.length;
}`,
      { builderLength: [3] },
    ],
    [
      "a call of a function with an early return",
      `function increment(value: number): number {
  if (value > 0) return value + 1;
  return 1;
}
export function run(): number { return increment(41); }`,
      { run: [] },
    ],
    [
      "Math.sin and %",
      `export function compute(value: number): number {
      return Math.sin(value) + (value % 5);
    }`,
      { compute: [3] },
    ],
    [
      "a parameter with a default",
      "export function withDefault(value: number = 41): number { return value + 1; }",
      { withDefault: [] },
    ],
    [
      "a boolean parameter and result",
      "export function flag(value: boolean): boolean { return !value; }",
      { flag: [true] },
    ],
    [
      "number parameters",
      "export function add(left: number, right: number): number { return left + right; }",
      { add: [3, 3] },
    ],
    ["a string handed through", "export function echo(value: string): string { return value; }", { echo: ["abc"] }],
    [
      "a string parameter with a default",
      `export function defaultEcho(value: string = "fallback"): string { return value; }`,
      { defaultEcho: [] },
    ],
    [
      "a boolean function that calls a number function",
      `function numeric(value: number): number { return value + 1; }
export function positive(value: boolean): boolean {
  return numeric(value ? 1 : 0) > 0;
}`,
      { positive: [true] },
    ],
    [
      "a call with untyped parameters",
      `function sameValue(left, right) { return left === right; }
function compare(left, right) { return sameValue(left, right); }
export function run(): number { return compare(1, 1) ? 42 : 0; }`,
      { run: [] },
    ],
    [
      "an async function without await",
      "export async function answer(): Promise<number> { return 42; }",
      { answer: [] },
    ],
    [
      "a module variable read by a function and a class",
      `let answer = 42;
export function readAnswer(): number { return answer; }`,
      { readAnswer: [] },
    ],
    [
      "a module variable read by a function and a class (2)",
      `class Answer {
  constructor() {}
  value(): number { return 42; }
}
export function readClass(): number { return new Answer().value(); }`,
      { readClass: [] },
    ],
    [
      "functions inside functions",
      `export function run(value: number): number {
  let bias = 3;
  function double(input: number): number { return input * 2; }
  function addBias(input: number): number { return input + bias; }
  return double(value) + addBias(value);
}`,
      { run: [3] },
    ],
    [
      "local variable",
      `function answer(): number { return 42; }
export function run(): number {
  const callable = answer;
  return callable();
}`,
      { run: [] },
    ],
    [
      "module object",
      `function answer(): number { return 42; }
const holder = { callable: answer };
export function run(): number { return holder.callable(); }`,
      { run: [] },
    ],
    [
      "a function as a value keeps its identity",
      `function answer(): number { return 42; }
export function run(): number {
  const first: any = answer;
  const second: any = answer;
  return first === second ? first() : -1;
}`,
      { run: [] },
    ],
    [
      "a function value called at once",
      `function add(value: number): number { return value + 1; }
export function run(): number { return add.call(undefined, 6); }`,
      { run: [] },
    ],
    [
      "a function value called at once (2)",
      `function add(value: number): number { return value + 1; }
export function run(): number { return add.apply(undefined, [6]); }`,
      { run: [] },
    ],
    [
      "functions beside classes and module code",
      `let moduleSeed = 40;
class LegacyBox { value(): number { return moduleSeed + 2; } }
function increment(value: number): number { return value + 1; }
export function run(value: number): number { return increment(value); }`,
      { run: [3] },
    ],
    [
      "a function that module code calls",
      `function increment(value: number): number { return value + 1; }
let seeded = increment(41);
export function run(): number { return seeded; }`,
      { run: [] },
    ],
    [
      "a function that a method calls",
      `function increment(value: number): number { return value + 1; }
class Box { value(): number { return increment(41); } }
export function run(): number { return new Box().value(); }`,
      { run: [] },
    ],
    [
      "a function before one that prints",
      `export function codeAtStart(value: string): number {
  return value.charCodeAt(0);
}
export function caller(value: string): number {
  return codeAtStart(value);
}
export function lateDirect(value: any = "A"): boolean {
  return value === "A";
}`,
      { codeAtStart: ["abc"], caller: ["abc"], lateDirect: [] },
    ],
    [
      "an untyped default parameter that the call leaves out",
      `export function lateDirect(value: any = "A"): boolean { return value === "A"; }`,
      { lateDirect: [] },
    ],
    ["the last program", "export function add(a: number, b: number): number { return a + b; }", { add: [3, 3] }],
  ]);
});
