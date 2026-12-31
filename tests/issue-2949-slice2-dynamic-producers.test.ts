// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #2949 slice 2: a parameter and a result without an annotation carry any value through a function.
import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

describe("#2949 slice 2: values without a type pass through", () => {
  const shapes: [label: string, source: string][] = [
    ["identity", "export function f(x) { return x; }"],
    ["pass-through", "function g(x) { return x; }\nexport function f(x) { return g(x); }"],
    ["const alias", "export function f(x) { const y = x; return y; }"],
  ];

  it.each(shapes)("%s", async (_label, source) => {
    const { f } = await js2Exports(source);
    for (const value of [42, "hello", null, undefined, true]) expect(f!(value)).toBe(value);
    expect(f!({ a: 1 })).toEqual({ a: 1 });
  });

  it("a parameter that nothing reads", async () => {
    expect((await js2Exports("export function f(x) { return 1; }")).f!("whatever")).toBe(1);
  });
});
