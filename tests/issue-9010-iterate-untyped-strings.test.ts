// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9010 — a string the checker does not type as one, iterated on the Prepared path.
import { describe, expect, it } from "vitest";

import { analyzeMultiSource } from "../src/checker/index.js";
import { stringLane } from "../src/ir/dynamic/source-dynamic-contracts.js";
import { programObjects } from "../src/ir/objects/source-plain-objects.js";
import { foldsBuiltinMember, pristineBuiltinGlobal } from "../src/ir/realm/builtin-global-binding.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
/** The untyped values each iteration is tried on: pairs, lone surrogates, no value, and what is no string. */
const EACH = String.raw`
var out = "";
["a\uD83D\uDE00b", "\uDE00x\uD83D", "", [1, "\uD83D\uDE00"], new Set(["p", "q"])].forEach(function (v) { out += f(v) + ";"; });`;

describe("#9010 iterating an untyped string", () => {
  it.each([
    ["for-of", `function f(v) { var r = ""; for (var c of v) r += c + c.length + ","; return r; }`],
    [
      "for-of left early",
      `function f(v) { var r = 0; for (const c of v) { if (c === "b" || c === "q") break; r++; } return r; }`,
    ],
    ["array spread", `function f(v) { return [0, ...v, 9].join("|"); }`],
    ["argument spread", `function f(v) { return Array.of(...v).length; }`],
    ["array pattern", `function f(v) { const [a, ...r] = v; return a + "/" + r.join("|"); }`],
    ["nested array pattern", `function f(v) { const { p: [a, b] } = { p: v }; return a + "/" + b; }`],
    [
      "array pattern of a for-of",
      `function f(v) { let r = ""; for (const [a, b] of [v]) r += a + "/" + b; return r; }`,
    ],
    ["array pattern of a parameter", `function g([a, b]) { return a + "/" + b; }\nfunction f(v) { return g(v); }`],
    ["Array.from", `function f(v) { return Array.from(v, function (c, i) { return c + i; }).join("|"); }`],
    ["collection constructor", `function f(v) { return new Set(v).size; }`],
    ["yield*", `function* g(v) { yield* v; }\nfunction f(v) { return Array.from(g(v)).join("|"); }`],
  ])("%s", (_, f) => agreesWithNode(f + EACH), SLOW);

  it(
    "a program that names the key: the method as a value, and String.prototype's replaced",
    async () => {
      await agreesWithNode(
        `function has(v) { return typeof v[Symbol.iterator]; }
function f(v) { return [...v].join("|"); }
var out = has("ab") + has([]) + has({}) + f("ab");`,
      );
      await agreesWithNode(
        `function f(v) { return [...v].join("|"); }
var kept = String.prototype[Symbol.iterator];
String.prototype[Symbol.iterator] = function* () { yield "mine"; };
var out = f("ab") + f([1]);
String.prototype[Symbol.iterator] = kept;`,
        true,
        runnerOptions(),
      );
    },
    SLOW,
  );

  it("holds String iterators for an iterated value that is a string or has no type", () => {
    const holds = (source: string) => {
      const ast = analyzeMultiSource({ "./entry.ts": source }, "./entry.ts");
      const globals = {
        isPristineGlobal: pristineBuiltinGlobal(ast.checker, ast.sourceFiles),
        foldsBuiltinMember: foldsBuiltinMember(ast.checker, ast.sourceFiles),
      };
      const lane = stringLane(ast.checker);
      const objects = programObjects(ast.sourceFiles, false, globals, undefined, undefined, undefined, lane);
      return objects.realmFamilies.has("stringIterator");
    };
    expect(holds("function f(v) { for (const c of v); }")).toBe(true);
    expect(holds("function f([a]) { return a; }")).toBe(true);
    expect(holds("function f(v: unknown) { return Array.from(v as any); }")).toBe(true);
    expect(holds("function f(v: number[]) { for (const c of v); }")).toBe(false);
    expect(holds("[[1, 2]].map(([a, b]) => a + b);")).toBe(false);
    expect(holds("[[1, 2]].sort(([a], [b]) => a - b);")).toBe(false);
    expect(holds("Promise.all([1, 2]).then(([a, b]) => a + b);")).toBe(false);
    expect(holds("function f([a]: number[]) { return a; }")).toBe(false);
    expect(holds("function f(v: Map<number, number>) { for (const [a, b] of v); }")).toBe(false);
    expect(holds("function f(v) { return v.length; }")).toBe(false);
  });
});
