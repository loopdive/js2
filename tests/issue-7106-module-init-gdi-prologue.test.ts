// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — what is there before the first statement of a file runs
// (GlobalDeclarationInstantiation, §16.1.7).
import { expect, it } from "vitest";
import { bothAnswers, printedLines } from "./helpers/both-answers.js";

it("a script's top-level function is a property of the global object", async () => {
  const lines = await printedLines(`
    var own = Object.getOwnPropertyDescriptor(globalThis, "f");
    console.log(own.value === f, own.writable, own.enumerable, own.configurable);
    let n = 0;
    n = n + 1;
    function f() { return n; }
    console.log(globalThis.f());`);
  expect(lines).toEqual(["true true true false", "1"]);
});

it.each([
  [
    "a module `var` read before its declaration is undefined (#4489)",
    `var early = w === undefined; var w = "1"; w++;
     export function probe(): number { return early ? 1 : 0; }`,
    1,
  ],
  [
    "a function that is written later is there at the start (#2931)",
    `function g(): number { return 1; }
     function swap(): void { g = function () { return 2; }; }
     let first = 3;
     first = first + 1;
     export function probe(): number { const before = g(); swap(); return first * 100 + before * 10 + g(); }`,
    412,
  ],
])("%s", async (_, source, answer) => {
  const { js2, node } = await bothAnswers(source, "probe", [], { skipSemanticDiagnostics: true });
  expect(js2).toBe(answer);
  expect(node).toBe(answer);
});
