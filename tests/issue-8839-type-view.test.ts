// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) Small programs with the types the compiler gives them, kept as `<program>.typed.ts` in
// tests/fixtures/type-view. After an intended change, `npx vitest run tests/issue-8839-type-view.test.ts -u` rewrites
// them.
import { describe, expect, it } from "vitest";
import { type Spot, viewTypes } from "../scripts/lib/type-view/spots.mts";
import { ts } from "../src/ts-api.js";

/** `name: type` for every declared name and function of `source`, in source order. */
function typesOf(source: string): Record<string, string> {
  const named = ({ kind, node }: Spot): string => {
    const { name } = node as ts.NamedDeclaration;
    return kind === "result" ? `${name?.getText()}()` : name!.getText();
  };
  const spots = viewTypes("source.js", source).spots.filter(({ kind }) => kind !== "expression");
  return Object.fromEntries(spots.map((spot) => [named(spot), spot.type]));
}

describe("#8839 — the types behind a program", () => {
  it("counts every store and every way a value can arrive", () => {
    const types = typesOf(`
      function mixed(a, b = "x") { a = a || null; return a; }
      mixed(1); mixed(2, true);
      function early() { var seen = late; var late = 1; return seen; }
      early();
      function none(x) { if (x) return; }
      none(1);
      function sum(p) { return p + 1; }
      const passed = sum;
      function spread(q) { return q; }
      spread(...[1]);
      function reads(r) { arguments[0] = "s"; return r; }
      reads(1);
      let swapped = function (s) { return 1; };
      const before = swapped(1);
      swapped = null;
      export function shown(t) { return -t; }
      function count() { let counter; counter = 1n; counter++; return counter; }
      count();
      const either = before ? [] : {};
      const text = \`\${either}\`;
    `);
    expect(types).toEqual({
      "mixed()": "number | null",
      a: "number | null",
      b: "boolean | string",
      "early()": "number | undefined",
      seen: "number | undefined",
      late: "number | undefined",
      "none()": "void",
      x: "number",
      "sum()": "number | string",
      p: "any",
      passed: "Function",
      "spread()": "number | undefined",
      q: "number | undefined",
      "reads()": "number",
      r: "number",
      swapped: "Function | null",
      "undefined()": "number",
      s: "number",
      before: "number",
      "shown()": "bigint | number",
      t: "any",
      "count()": "bigint",
      counter: "bigint",
      either: "Record<string, any> | any[]",
      text: "string",
    });
  });

  it.each<[string, string, Record<string, string>]>([
    ["a bare return", "function f(x) { if (x) { return; } else { return 1; } } f(1);", { "f()": "number | undefined" }],
    [
      "a function and a var of one name",
      "function h() { return 1; } var h = function () { return 's'; }; var r = h();",
      { r: "any" },
    ],
    ["a function named as its parameter", "function o(f) { function f() {} return f; } var r = o(1);", { r: "any" }],
    ["two parameters of one name", "function f(q, q) { return q; } var r = f(1, 's');", { r: "any" }],
    ["a var written through the global object", "var x = 1; this.x = 's'; var r = x;", { r: "any" }],
    ["a call through the global object", "function f(p) { return p; } this.f('s'); f(1);", { p: "any" }],
    ["a function that its block and the file share", "{ function g(p) { return p; } g(1); } g('s');", { p: "any" }],
    [
      "an array pattern longer than its string",
      "function f() { let a = 'x'; [a] = ''; return a; } f();",
      { a: "string | undefined" },
    ],
    [
      "a use before the declaration that decides it",
      "const t = make(); function make() { return 'a'; } function f(s) { for (const c of s) return c; return 'q'; } f(t);",
      { c: "string", s: "string", "f()": "string" },
    ],
  ])("%s", (_, source, expected) => {
    expect(typesOf(source)).toMatchObject(expected);
  });

  it("does not take the truth of a condition for its value", () => {
    const { spots } = viewTypes(
      "source.js",
      "function f(a, b) { if ((a && b)) return 1; if ((0, a || b)) return 2; } f('s', 't');",
    );
    const conditions = spots.filter(({ node }) => /&&|\|\|/.test(node.getText()) && !ts.isFunctionLike(node));
    expect(new Set(conditions.map(({ type }) => type))).toEqual(new Set(["string"]));
  });

  it("knows no name that eval can write", () => {
    expect(typesOf(`function f(code) { var local = "a"; eval(code); return local; } f("local = 1");`)).toMatchObject({
      code: "any",
      "f()": "any",
    });
  });
});
