// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7632 — code that `new Function` makes and the module see the same value of a function's name.
import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";
import { scriptLines } from "./helpers/script-lines.js";

describe("#7632 names that code made at run time shares with the program", () => {
  it("a module may name Function, and only the call with a text made at run time throws (docs/cli.md)", async () => {
    const { c, f, s } = await js2Exports(
      `function d(v: string): string { return v; }
      export function c(): number { const fn: any = new Function(d("a")); return 1; }
      export function f(): number { const F: any = Function; return 1; }
      export function s(): any { return 1; }`,
      { skipSemanticDiagnostics: true },
    );
    expect([f!(), s!()]).toEqual([1, 1]);
    expect(() => c!()).toThrow("Not supported by js2");
  });

  it("a new value of the name is seen on both sides", async () => {
    expect(
      await scriptLines(`
        function d(v) { return "first " + v; }
        LOG(new Function("return d('a')")());
        new Function("d = function (v) { return 'second ' + v; }")();
        LOG(d("b"));
        d = function (v) { return "third " + v; };
        LOG(new Function("return d('c')")());`),
    ).toEqual(["first a", "second b", "third c"]);
  });
});
