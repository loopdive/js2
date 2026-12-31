// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9591: in a build that guards keys, `object[key]` leads to no prototype and no constructor, even where data has the
 * name of one. What the program keeps typed stays so, and functions that take a key still find both.
 */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import type { ts } from "../src/ts-api.js";
import { run } from "./helpers/sealed-programs.js";

const DATA = `var data = JSON.parse('{"__proto__": {"n": 5, "x": 7}, "constructor": {"n": 6}}');`;
const CLASS = `class A { constructor() { this.n = 1; } get v() { return this.n; } } var a = new A; ${DATA}`;

describe("#9591 guarded keys", { timeout: 120_000 }, () => {
  it.each([
    [
      "a merge of data into an object",
      `var to = {}; try { for (var k of Object.keys(data)) for (var n of Object.keys(data[k])) to[k][n] = data[k][n]; }
       catch (e) { return [a.v, e instanceof TypeError, {}.x].join(); }`,
      "1,true,",
      true,
    ],
    [
      "data as keys of an instance",
      `for (var k of Object.keys(data)) if (a[k] !== undefined) return k; return a.v;`,
      "1",
      false,
    ],
    [
      "an own property `__proto__`",
      `var to = {}; for (var k of Object.keys(data)) to[k] = data[k]; return [a.v, to.__proto__.x, to.x, to.constructor.n].join();`,
      "1,7,,6",
      true,
    ],
    [
      "`Reflect.get`, which no guard stops",
      `for (var k of Object.keys(data)) { var got = Reflect.get(a, k); if (k === "__proto__") got.x = 7; } return [a.v, a.x, got === A].join();`,
      "1,7,true",
      false,
    ],
    [
      "`Reflect.set`, which no guard stops",
      `for (var k of Object.keys(data)) if (k === "__proto__") Reflect.set(a, k, data[k]); return [a.n, a.v, a.x].join();`,
      "1,,7",
      false,
    ],
    [
      "an own property `__proto__` that a spelled name stored",
      `var to = Object.create(null); to.__proto__ = a; for (var k of Object.keys(data)) if (to[k]) to[k].n = "x"; return a.v;`,
      "x",
      false,
    ],
    [
      "a getter of the language, which no guard stops",
      `for (var k of Object.keys(data)) if (k === "__proto__") Object.defineProperty(data, "g", { get: Reflect.get.bind(null, a, k) });
       data["g"].x = 7; return [a.v, a.x].join();`,
      "1,7",
      false,
    ],
  ])("beside %s", async (_, body, answer, isKnown) => {
    for (const target of ["standalone", "linear"])
      expect(await run(`${CLASS} function test() { ${body} }`, "real", { guardKeys: true, target })).toEqual({
        answer,
        sealed: isKnown ? ["A"] : expect.anything(),
      });
  });

  /** Whether the analysis still knows what `sum` gives after `code` has run on data with the names of both. */
  function keepsNumbers(code: string, guardsKeys: boolean): boolean {
    const text = `${DATA} const list = new Float64Array(4); const to = {};
      function sum() { let all = 0; for (let i = 0; i < 4; i++) all += list[i] ?? 0; return all; }
      for (const k of Object.keys(data)) for (const n of Object.keys(data[k])) { ${code} } const all = sum();`;
    const { entryFile, checker } = analyzeMultiSource({ "./a.js": text }, "./a.js", undefined, { allowJs: true });
    const known = knownTypes(entryFile, checker, { isCompiled: true, guardsKeys });
    const last = entryFile.statements.at(-1) as ts.VariableStatement;
    const { types, open } = known.expression(last.declarationList.declarations[0]!.initializer!);
    return !open && [...types].every((type) => type === "number" || type === "int32");
  }

  it.each([
    ["to[k][n] = data[k][n];", true],
    ["to[k][k] = data[k];", true],
    ["Reflect.get(to, k)[n] = data[k][n];", false],
  ])("leave the numbers of a typed array known beside `%s`: %s", (code, isKept) => {
    expect(keepsNumbers(code, true)).toBe(isKept);
    expect(keepsNumbers(code, false)).toBe(false);
  });
});
