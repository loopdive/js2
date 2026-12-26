// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { editText } from "../src/ir-option/edited-text.js";

it("#9571 compiles a program that calls eval with a parameter on its last line", async () => {
  const source = "export function run(code) { return eval(code) }";
  const result = await compile(source, { fileName: "app.js", allowJs: true, ir: true });
  expect(result.success).toBe(true);
  expect(result.performanceReport!.functions.every(({ line }) => line === 1)).toBe(true);
});

it("#9571 finds the end of the line for a place after it, and the place itself elsewhere", () => {
  const { text, locate } = editText("ab\ncd", [[1, 1, "XX"]]);
  expect(text).toBe("aXXb\ncd");
  expect(locate!({ line: 1, column: 4 })).toEqual({ line: 1, column: 2 });
  expect(locate!({ line: 1, column: 99 })).toEqual({ line: 1, column: 3 });
  expect(locate!({ line: 2, column: 2 })).toEqual({ line: 2, column: 2 });
  expect(locate!({ line: 2, column: 99 })).toEqual({ line: 2, column: 3 });
});
