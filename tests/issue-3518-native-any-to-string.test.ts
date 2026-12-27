// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { compile } from "../src/index.js";

const cases = [
  {
    name: "dynamic scalars and nullish values",
    setup: "",
    expression: `render(null) + ":" + render(undefined) + ":" + render(seed) + ":" + render(seed > 0)`,
  },
  {
    name: "boxed primitive wrappers",
    setup: "",
    expression: `render(new Number(seed)) + ":" + render(new Boolean(seed)) + ":" + render(new String("xy"))`,
  },
  {
    name: "own wrapper override",
    setup: "",
    expression: `(() => { const wrapped: any = new String("xy"); wrapped.toString = function() { return "own" + seed; }; return render(wrapped); })()`,
  },
  {
    name: "open object method reduction",
    setup: "",
    expression: `render({ toString: function() { return "object" + seed; } })`,
  },
  {
    name: "nominal class method reduction",
    setup: `class Named { value: number; constructor(value: number) { this.value = value; } toString(): string { return "class" + this.value; } }`,
    expression: `render(new Named(seed))`,
  },
  { name: "error rendering", setup: "", expression: `render(new TypeError("bad" + seed))` },
  { name: "arguments brand", setup: `function args(): string { return render(arguments); }`, expression: `args()` },
  { name: "date rendering", setup: "", expression: `render(new Date(seed))` },
] as const;
it.each(cases)("real compiler and native Node agree for $name", async (row) => {
  const source = `function render(value: any): string { return "" + value; }\n${row.setup}\nexport function run(seed: number): number { const text = ${row.expression}; let result = 0; for(let i = 0; i < text.length; i++) result = (result * 31 + text.charCodeAt(i)) | 0; return result; }`;
  // Native oracle erases only the explicitly written TS annotations in this fixture.
  const js = source.replace(/:\s*(any|string|number)\b/g, "").replace(/^export /gm, "");
  const oracle = new Function(js + "\nreturn run;")() as (seed: number) => number;
  // Standalone's documented local Date environment is UTC. Keep the source and
  // seeds identical, and isolate the reference environment instead of mutating
  // this process's timezone or hard-coding a renderer-specific expected hash.
  const utcRows: { seed: number; hash: number; text: string }[] | undefined =
    row.name === "date rendering"
      ? JSON.parse(
          execFileSync(
            process.execPath,
            [
              "--input-type=module",
              "-e",
              `const {run, render} = new Function(${JSON.stringify(js)} + "\\nreturn {run, render};")(); console.log(JSON.stringify([2,7].map(seed => ({seed, hash:run(seed), text:render(new Date(seed))}))));`,
            ],
            { env: { ...process.env, TZ: "UTC" }, encoding: "utf8", timeout: 5000 },
          ),
        )
      : undefined;
  if (utcRows) console.info("AnyToString isolated Node UTC oracle", JSON.stringify(utcRows));
  const result = await compile(source, { target: "standalone" });
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  expect(result.imports).toEqual([]);
  expect(WebAssembly.validate(result.binary)).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  for (const seed of [2, 7]) {
    const expected = utcRows ? utcRows.find((item) => item.seed === seed)!.hash : oracle(seed);
    expect((instance.exports.run as (n: number) => number)(seed)).toBe(expected);
  }
});
