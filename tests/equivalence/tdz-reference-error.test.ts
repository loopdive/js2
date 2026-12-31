import { describe, expect, test } from "vitest";
import { compile, compileToWasm, evaluateAsJs, instantiateWithRuntime } from "./standalone-helpers.js";

/** Programs that read or write a name before its declaration at top level. */
const TOO_EARLY = {
  "let: use in a prior statement": "x; let x;",
  "let: self-reference in the initializer": "let x = x + 1;",
  "const: use in a prior statement": "x; const x = 1;",
  "const: self-reference in the initializer": "const x = x + 1;",
  "let: assignment before the declaration": "x = 1; let x;",
};

/** The same in a function that reports the error it caught. */
const CAUGHT = {
  "in a block": "x; let x = 1;",
  "in the initializer": "let x: number = x + 1;",
  "assignment before the declaration": "x = 1; let x: number;",
};

const VALID = {
  "var is hoisted": "x = 1; var x = 2; export function test(): number { return x; }",
  "a function reads the name later":
    "function f() { return x; } let x = 5; export function test(): number { return f(); }",
  "use after the declaration": "let x = 5; const y = x + 1; export function test(): number { return y; }",
};

describe("a name read before its declaration throws (#428)", () => {
  for (const [name, source] of Object.entries(TOO_EARLY)) {
    test(name, async () => {
      expect(() => evaluateAsJs(source)).toThrow(ReferenceError);
      const result = await compile(source, { allowJs: true });
      expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
      await expect(instantiateWithRuntime(result)).rejects.toThrow();
    });
  }

  for (const [name, statements] of Object.entries(CAUGHT)) {
    test(`caught, ${name}`, async () => {
      const source = `export function test(): number {
        try { ${statements} return 0; } catch (error) { return error instanceof ReferenceError ? 1 : 2; }
      }`;
      expect(evaluateAsJs(source).test!()).toBe(1);
      expect((await compileToWasm(source)).test!()).toBe(1);
    });
  }

  for (const [name, source] of Object.entries(VALID)) {
    test(name, async () => {
      expect((await compileToWasm(source)).test!()).toBe(evaluateAsJs(source).test!());
    });
  }
});
