// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9166) On the IR path a small program can call `toString` and `valueOf` of a number and a Boolean. */
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

async function answer(body: string): Promise<{ readonly value: unknown; readonly size: number }> {
  const result = await compile(`export function run() { ${body} }`, { ir: true, fileName: "input.js" });
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return { value: wrapCompiledExports(result, instance).run(), size: result.binary.length };
}

// Each one is a program of its own: a program that holds the prototypes for another reason always worked.
it.each([
  ["a Boolean", "const x = true; return x.toString();", "true"],
  ["a number", "const x = 5; return x.toString();", "5"],
  ["a radix", "return (255).toString(16);", "ff"],
  ["an element", "const a = [true]; return a[0].valueOf() + '';", "true"],
  ["a literal key", "const x = 5; return x['toString']();", "5"],
  ["a retyped variable", "let y = 's'; y = true; return y.toString();", "true"],
  ["an untyped parameter", "const f = (v) => v.toString(); return f(1) + f(true) + f('s');", "1trues"],
  ["an object pattern", "const x = 5; const { toString } = x; return typeof toString;", "function"],
])("converts %s", async (_, body, value) => {
  expect((await answer(body)).value).toBe(value);
});

it("adds the prototypes only where a conversion is read", async () => {
  const [joined, converted] = [await answer("return `${5}${true}`;"), await answer("return true.toString();")];
  expect([joined.value, converted.value]).toEqual(["5true", "true"]);
  expect(joined.size).toBeLessThan(converted.size);
});
