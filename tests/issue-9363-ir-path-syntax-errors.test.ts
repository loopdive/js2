// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9363) A program that is no JavaScript is refused on the IR path, with the errors the legacy compiler reports. */
import { describe, expect, it } from "vitest";
import { compile, compileMulti, type CompileOptions, type CompileResult } from "../src/index.js";

const SLOW = 60_000;

const rows = ({ errors }: CompileResult) =>
  errors.map(({ line, column, severity, message }) => [line, column, severity, message]);

const REFUSED: readonly (readonly [string, string])[] = [
  ["two.js", "let a; let a;"],
  ["two.ts", "let a; let a;"],
  ["return.js", "return 1"],
  ["break.js", "export function f() { break; }"],
  ["with.js", "'use strict'; with ({}) {}"],
  ["head.js", "if ("],
  // Only the early errors know this one: TypeScript has no diagnostic for it.
  ["class.js", "if (1) class C {}"],
  ["class.ts", "if (1) class C {}"],
];

describe("#9363 — syntax errors on the IR path", () => {
  it.each(REFUSED)(
    "%s: %s",
    async (fileName, source) => {
      const ir = await compile(source, { fileName, ir: true });
      const legacy = await compile(source, { fileName, ir: false });
      expect(ir.success).toBe(false);
      expect(ir.binary).toHaveLength(0);
      expect(rows(ir)).toEqual(rows(legacy));
      expect(new Set(ir.errors.map(({ file }) => file))).toEqual(new Set([fileName]));
    },
    SLOW,
  );

  it(
    "JavaScript of a dependency does not refuse the program, as in the legacy compiler",
    async () => {
      const files = {
        "./main.ts": 'import { f } from "./dep.js"; export const g = (): number => f();',
        "./dep.js": "export function f() { return 1; } function late() { let a; let a; }",
      };
      const compiled = (options: CompileOptions) => compileMulti(files, "./main.ts", { allowJs: true, ...options });
      expect((await compiled({ ir: true })).success).toBe(true);
      expect((await compiled({ ir: false })).success).toBe(true);
    },
    SLOW,
  );
});
