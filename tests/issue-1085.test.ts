import { describe, test, expect } from "vitest";
import { compileAndRunTestNumber as compileAndRun } from "./helpers/compile.js";

describe("#1085 — bodyUsesArguments iterative walker", () => {
  test("arguments.length works in regular function", async () => {
    expect(
      await compileAndRun(`
      export function test(): number {
        function f(a: number, b: number, c: number) { return arguments.length; }
        return f(1, 2, 3);
      }
    `),
    ).toBe(3);
  });

  test("nested function has own arguments binding", async () => {
    expect(
      await compileAndRun(`
      export function test(): number {
        function outer(a: number, b: number) {
          function inner(x: number) { return arguments.length; }
          return inner(10);
        }
        return outer(1, 2);
      }
    `),
    ).toBe(1);
  });
});
