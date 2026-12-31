// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #1006, #1163 — `eval` of a text that the compiler can read: what it answers, declares and throws.
import { expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";

it("eval of a known text answers and throws as in Node", async () => {
  const { js2, node } = await allAnswers(`
    export const arithmetic = (): any => eval("1 + 2");
    export const string = (): any => eval('"hello"');
    export const concatenation = (): any => eval('"foo" + "bar"');
    export const textOfTwo = (): any => eval("1 + " + "2");
    export const template = (): any => eval(\`10 * 4\`);
    export const declares = (): any => eval("var x = 42; x");
    export const nested = (): any => eval('eval("40 + 2")');
    export const indirect = (): any => (0, eval)("100 - 58");
    export const indirectBuiltIn = (): any => (0, eval)("Math.max(1, 2)");
    export const indirectOwnNames = (): any => (0, eval)("let a = 3; a * 2");
    export const indirectFunction = (): any => (0, eval)("(function (b) { return b + 1; })")(4);
    export const changesType = (): any => eval("var y = 1; y = 'a'; y");
    export const callsWithOtherType = (): any => eval("Math.max('3', 1)");
    export const nothing = (): any => (eval as any)() === undefined;
    const caught = (run: () => unknown): string => { try { run(); return "no error"; } catch (e: any) { return e.name; } };
    export const invalid = (): string => caught(() => eval("@@@"));
    export const throwsType = (): string => caught(() => eval("throw new TypeError('boom')"));
    export const throwsInside = (): string => caught(() => eval("(function () { throw new Error('boom'); })()"));
  `);
  expect(js2).toEqual(node);
});
