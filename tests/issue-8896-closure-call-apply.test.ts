// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8896) `.call` and `.apply` of a constant function stopped the compile; sums of untyped products threw. */
import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const ADD = "const add = (a: number, b: number): number => a + b;";
const CALLS = {
  "call of a constant arrow function": `${ADD} export function test() { return add.call(null, 10, 20); }`,
  "apply of an array literal": `${ADD} export function test() { return add.apply(null, [10, 20]); }`,
  "apply of an array in a variable": `${ADD} export function test() {
    const pair: [number, number] = [3, 4];
    return add.apply(null, pair);
  }`,
  "call with a spread": `${ADD} export function test() {
    const pair: [number, number] = [3, 4];
    return add.call(null, ...pair);
  }`,
  "an optional call": `${ADD} export function test() { return (add as any).call?.(null, 1, 2); }`,
  "a receiver": `const scale = function (this: any, by: number): number { return this.size * by; };
    export function test() { return scale.call({ size: 5 }, 20); }`,
  "a callback": `const plusOne = (of: (x: number) => number, x: number): number => of(x) + 1;
    const triple = (x: number) => x * 3;
    export function test() { return plusOne.call(null, triple, 7); }`,
  "a replaced Function.prototype.call": `${ADD} export function test() {
    const call = Function.prototype.call;
    (Function.prototype as any).call = function () { return 99; };
    const answer = add.call(null, 1, 2);
    Function.prototype.call = call;
    return answer;
  }`,
};

describe("#8896 call and apply of a constant function answer as in Node", () => {
  it.each(Object.entries(CALLS))("%s", async (_name, source) => {
    const [ours, node] = [await js2Exports(source), nodeExports(source)];
    expect(ours.test!()).toBe(node.test!());
  });
});

const SUMS = {
  "a product": "sum = sum + x * x;",
  "a product first": "sum = x * x + sum;",
  "a negation and a complement": "sum = sum + -x + ~x;",
  "a product of BigInts, where x is one": "sum = sum + x * x; if (sum < 0) return BigInt(1);",
};

describe("#8896 a sum of products of untyped values answers as in Node", () => {
  it.each(Object.entries(SUMS))("%s", async (_name, step) => {
    const source = `export function test(values: any[]): any { let sum = 0; for (const x of values) { ${step} } return sum; }`;
    const [ours, node] = [await js2Exports(source), nodeExports(source)];
    for (const values of [[1, 2, 3], ["4", "b"], [null, true], [undefined]])
      expect(ours.test!(values)).toBe(node.test!(values));
    expect(() => node.test!([2n])).toThrow(TypeError);
    expect(() => ours.test!([2n])).toThrow();
  });
});
