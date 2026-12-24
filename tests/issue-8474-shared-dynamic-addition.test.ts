// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8474 — a dynamic `+` whose operands do not decide what it does adds two Numbers in place and calls the program's one
// shared function for anything else. The answers are node's, in a fresh realm; the sharing is read from the module.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import {
  abortBodies,
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  yieldToRpc,
} from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

afterEach(() => vi.restoreAllMocks());

const SHARED = "__dynamic_add";
const ADD = "function add(a, b) { return a + b; }\n";

/** One value of every kind `+` tells apart; `trace` records the conversions. */
const VALUES = [
  "1",
  "2.5",
  "0 / 0",
  "-0",
  "1073741823",
  "'s'",
  "''",
  "'7'",
  "true",
  "undefined",
  "null",
  "[1, 2]",
  "({ a: 1 })",
  "({ valueOf: function () { trace += 'v'; return 5; } })",
  "({ valueOf: function () { return {}; }, toString: function () { trace += 't'; return 'T'; } })",
  "({ valueOf: function () { trace += 'x'; throw 9; } })",
  "new Number(4)",
  "new String('w')",
  "new Error('e')",
];

async function emitted(source: string) {
  await yieldToRpc();
  const { success, binary, wat } = await compile(source, { ...runnerOptions(), emitWat: true });
  expect(success).toBe(true);
  return {
    bytes: binary.length,
    functions: watFunctionNames(wat!).filter((name) => name === SHARED).length,
    calls: watCallTargets(wat!, wat!).filter((target) => target === SHARED).length,
  };
}

describe("#8474 — the dynamic `+`", { timeout: 180_000 }, () => {
  it("answers as node for every pair of kinds, converting left before right", async () => {
    await agreesWithNode(
      `var trace = "", out = "", VALUES = [${VALUES.join(", ")}];\n${ADD}` +
        `for (var i = 0; i < ${VALUES.length}; i++) for (var j = 0; j < ${VALUES.length}; j++) {\n` +
        `  var r; try { var s = add(VALUES[i], VALUES[j]); r = typeof s + s + (s === 0 ? 1 / s : ""); } catch (e) { r = "threw " + e; }\n` +
        `  out += r + trace + "|"; trace = "";\n}`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  });

  it("answers as node in chains, compound assignments and beside operands of a known kind", async () => {
    await agreesWithNode(
      `${ADD}function chain(a, b, c) { return a + b + c; }\n` +
        `function sum(a, n) { var s = 0; for (var i = 0; i < n; i++) s += a; return s; }\n` +
        `function known(a) { return [1 + a, a + "k", a + null, a + true, typeof (a + a), (a + "").length].join(); }\n` +
        `var out = [chain(1, 2, 3), chain(1, 2, "x"), chain("x", 1, 2), chain(true, null, undefined), sum(0.1, 3), sum("q", 3),\n` +
        `  known(2), known("n"), add(add(1, 2), add("a", 3))].join("|");`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  });

  it("converts the left operand completely before the right one, and stops at a throw", async () => {
    await agreesWithNode(
      `${ADD}var out = "", trace = "";\n` +
        `function noted(name, primitive) { return {\n` +
        `  valueOf: function () { trace += name + ".valueOf "; if (primitive === undefined) return {}; return primitive; },\n` +
        `  toString: function () { trace += name + ".toString "; if (name === "bad") throw "stop"; return name; } }; }\n` +
        `function hinted(name) { var o = noted(name); o[Symbol.toPrimitive] = function (hint) { trace += name + "." + hint + " "; return 1; }; return o; }\n` +
        `var symbol = { valueOf: function () { trace += "symbol "; return Symbol("s"); } };\n` +
        `[[noted("l", 1), noted("r", 2)], [noted("l"), noted("r")], [noted("bad"), noted("r", 2)], [noted("l", 1), noted("bad")],\n` +
        `  [hinted("l"), noted("r", "t")], [noted("l", "s"), hinted("r")], [symbol, noted("r", 2)], [noted("l", "s"), symbol],\n` +
        `  [Symbol("s"), noted("r", 2)], [1, noted("r", 2)], [noted("l", 2), 1]].forEach(function (pair) {\n` +
        `  var r; try { r = add(pair[0], pair[1]); } catch (e) { r = typeof e === "string" ? e : e.name; }\n` +
        `  out += trace + "= " + r + "|"; trace = "";\n});`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  });

  it("`+=` on a property reads it once, before the right side, and writes it last", async () => {
    await agreesWithNode(
      `var trace = "", stored = 1;\n` +
        `var box = { get p() { trace += "get "; return stored; }, set p(v) { trace += "set:" + v + " "; stored = v; } };\n` +
        `function key() { trace += "key "; return "p"; }\n` +
        `function right(v) { trace += "right "; return { valueOf: function () { trace += "valueOf "; return v; } }; }\n` +
        `function bump(o, v) { o.p += right(v); o[key()] += v; }\n` +
        `bump(box, 2); bump(box, "x"); bump(box, 0.5);\nvar out = trace + stored;`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  });

  it("a Symbol operand is the TypeError, and @@toPrimitive reads the hint default", async () => {
    await agreesWithNode(
      `${ADD}var out = "", s = Symbol("d"), o = {}; o[Symbol.toPrimitive] = function (hint) { return hint; };\n` +
        `[[s, 1], [1, s], ["a", s], [o, 1], [1, o], [1, 2]].forEach(function (p) {\n` +
        `  try { out += add(p[0], p[1]) + "|"; } catch (e) { out += (e instanceof TypeError) + "|"; }\n});`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  });

  it("a program holds the algorithm once, and one more site costs a Number addition and its call", async () => {
    const sites = (count: number): string =>
      `${Array.from({ length: count }, (_, i) => `function f${i}(a, b) { return a + b; }`).join("\n")}\nif (f0(1, 2) !== 3) throw 1;`;
    const [one, many] = [await emitted(sites(1)), await emitted(sites(21))];
    expect([one.functions, many.functions]).toEqual([1, 1]);
    expect(many.calls).toBeGreaterThan(one.calls);
    // Written out at each site the algorithm costs 405 bytes a function (2026-12-22).
    expect((many.bytes - one.bytes) / 20).toBeLessThan(120);
  });

  it("a known string or two Numbers need no shared function", async () => {
    const { functions } = await emitted(
      `function text(a) { return "a" + a; }\nfunction count() { var c = 0; c = c + 1; return c + 2; }\nif (text(1) !== "a1" || count() !== 3) throw 1;`,
    );
    expect(functions).toBe(0);
  });

  it("a member read of a sum that has no answer stops the program only where it is reached", async () => {
    const reads = [
      "s.toString()",
      "s.toString(16)",
      "s.valueOf()",
      "s.toLocaleString()",
      "s.constructor",
      "s.__proto__",
      "(s.__proto__ = null)",
    ];
    await agreesWithNode(
      `${reads.map((read, i) => `function f${i}(a, b, c) { var s = a + b; if (c) return ${read}; return s; }`).join("\n")}\n` +
        `function guarded(a, b) { var s = a + b; if (typeof s !== "string" && typeof s !== "number") return s.toString(); return s; }\n` +
        `function closure(a, b) { var s = a + b; return function (c) { return c ? s.toString() : typeof s + s; }; }\n` +
        `var out = [${reads.map((_, i) => `f${i}(1, 2, false), f${i}("x", 2, false)`).join(", ")},\n` +
        `  guarded(1, 2), guarded("a", [1]), closure(1, 2)(false), closure("a", 2)(false)].join("|");`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
    await abortsAtRunTime(
      "function f(a, b) { var s = a + b; return s.toString; } f(1, 2);",
      runnerOptions(),
      "member read 'toString' of a value that may be a number or a string needs Number.prototype's properties and String.prototype's properties",
    );
  });

  it("answers as node for the reads, calls and writes a sum has an answer for", async () => {
    await agreesWithNode(
      `function f(a, b) { var s = a + b, r = [s.length, s[0], s["length"], delete s.x, s instanceof Object]; s.x = 1; r.push(s.x);\n` +
        `  try { s(); } catch (e) { r.push(e.name); } try { s.m(); } catch (e) { r.push(e.name); } return r.join(); }\n` +
        `function later(a, b) { var s = a + b; return function () { s = s + a; return typeof s === "string" ? s.length : s; }; }\n` +
        `var n = later(1, 2), t = later("ab", 1); var out = [f(1, 2), f("a", 2), f(true, null), n(), n(), t(), t()].join("|");`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  });

  it("(#8349) adds BigInts through the shared function, and rejects a BigInt with another primitive", async () => {
    await agreesWithNode(
      `${ADD}var one = BigInt("1"), wide = BigInt("18446744073709551615"), out = "";\n` +
        `var holder = { valueOf: function () { return one; } };\n` +
        `[[one, wide], [wide, wide], [one, "s"], ["s", wide], [holder, one], [one, 2], [true, one], [one, null], [1, 2]]` +
        `.forEach(function (p) { try { var v = add(p[0], p[1]); out += typeof v + v; } catch (e) { out += e.name; } });\n` +
        `var twice = add(add(one, one), one) === BigInt("3"); out += twice;`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  });

  it("a program with a `Symbol` of its own refuses in the converting function", async () => {
    expect(await abortBodies(`var Symbol = 3;\n${ADD}if (Symbol !== 3) throw 1;`, runnerOptions())).toEqual([
      expect.stringMatching(/^add: .*ToPrimitive of an object in a program that names 'Symbol'/),
    ]);
  });
});
