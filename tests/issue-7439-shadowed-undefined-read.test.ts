// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7439 — a read of a binding named `undefined` reads the binding, not the global value.
import { expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";

const main = (body: string): string => `export function main(): number { ${body} }`;

// Each read is `(undefined as any)`, so that the checker does not take it for the global value.
const CASES: readonly (readonly [string, string])[] = [
  ["module const", `const undefined = 42; ${main("return (undefined as any) + 1;")}`],
  ["module let", `let undefined: any = 42; ${main("return (undefined as any) + 1;")}`],
  ["module var (number)", `var undefined: any = 42; ${main("return (undefined as any) + 1;")}`],
  ["module function", `function undefined() {} ${main('return typeof undefined === "function" ? 43 : 0;')}`],
  ["module destructuring", `const { undefined } = { undefined: 42 }; ${main("return (undefined as any) + 1;")}`],
  ["parameter", `function g(undefined: any): number { return (undefined as any) + 1; } ${main("return g(42);")}`],
  ["local let", main("let undefined: any = 42; return (undefined as any) + 1;")],
  ["local var", main("var undefined: any = 42; return (undefined as any) + 1;")],
  ["local destructuring", main("const [undefined] = [42]; return (undefined as any) + 1;")],
  ["catch parameter", main("try { throw 42; } catch (undefined) { return (undefined as any) + 1; }")],
  ["closure capture", `const undefined = 42; const read = (): any => undefined; ${main("return read() + 1;")}`],
  ["unshadowed (control)", main("return undefined === void 0 ? 43 : 0;")],
];

it.each(CASES)("%s", async (_, source) => {
  const { js2, node } = await allAnswers(source);
  expect(js2).toEqual(node);
});

// #8896 gap: refused, "module binding undefined has no exact typed storage"
it.fails("module var (string)", async () => {
  await allAnswers(`var undefined: any = "x"; ${main("return (undefined as any).length + 42;")}`);
});
