// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8875 — on the Prepared path a program that binds the name `Symbol` below its script (typescript's compiler does)
// converts its objects as any other: only a reference to the global `Symbol` can reach `@@toPrimitive`. Each program
// computes `out`; a fresh realm of node evaluates the same source for the answer.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  refusal,
  runnerOptions,
  scriptRealmOut,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;
const THREE = `var three = { valueOf: function () { return 3; } }; function add(a, b) { return a + b; }
`;

describe("#8875 — a binding of the name `Symbol` below the script", () => {
  it.each([
    [
      "a function declaration the enclosing function hands out",
      `var M = {}; (function (M) { function Symbol(n) { this.n = n; } M.Symbol = Symbol; })(M);
var out = [add(three, 4), new M.Symbol(5).n].join();`,
    ],
    ["a parameter", `function f(Symbol) { return Symbol + 1; } var out = String(f(three));`],
    [
      "a `var` that is assigned",
      `var out = (function () { var Symbol; Symbol = three; return add(Symbol, 1); })() + "";`,
    ],
    ["a `let` of a block", `var out; { let Symbol = three; out = String(Symbol + 1); }`],
    ["a catch parameter", `var out; try { throw three; } catch (Symbol) { out = String(Symbol + 1); }`],
    [
      "a class, read by a closure",
      `var out = (function () { class Symbol { valueOf() { return 6; } }
  return function () { return String(new Symbol() + 1); }; })()();`,
    ],
    [
      "a function expression's own name",
      `var g = function Symbol(n) { return n ? Symbol(0) : 5; }; var out = g(1) + "," + add(three, 1);`,
    ],
    [
      "string conversions and the tag of an object",
      `(function () { function Symbol() {} return new Symbol(); })();
var o = { toString: function () { return "t"; } };
var out = [o].join() + \`\${o}\` + Object.prototype.toString.call(o) + [1, 2].concat([3]).length;`,
    ],
    [
      "RegExp and String methods",
      `(function () { function Symbol() {} return new Symbol(); })();
var out = "aXb".replace(/x/i, "-") + /a/.test("cat") + "a,b".split(",").length + "aXb".match(/X/);`,
    ],
  ])("%s", async (_, source) => agreesWithNode(THREE + source, true, runnerOptions(), scriptRealmOut), SLOW);
});

/** A program whose object converts by `S.toPrimitive`: node answers 10, OrdinaryToPrimitive would answer 4. */
const byGlobalSymbol = (read: string) => `(function () { function Symbol() {} return new Symbol(); })();
${read}
var o = { valueOf: function () { return 3; } }; o[S.toPrimitive] = function () { return 9; };
var out = String(o + 1); if (out !== "10") throw 1;`;

describe("#8875 — the global `Symbol` beside such a binding never gives the wrong answer", () => {
  it.each([
    ["by its name in the script", `var S = Symbol;`],
    ["by its name in evaluated code", `var S = (0, eval)("Symbol");`],
    ["as a property of globalThis", `var S = globalThis.Symbol;`],
    ["by a run-time key (#9730)", `var S = this[["Sym", "bol"].join("")];`],
  ])(
    "%s: read as the realm's",
    async (_, read) => agreesWithNode(byGlobalSymbol(read), true, runnerOptions(), scriptRealmOut),
    SLOW,
  );

  it.each([
    [
      "by its name in a parameter initializer, which sees no body `var`",
      `var S = (function (a = Symbol) { var Symbol = 1; return a; })();`,
    ],
  ])(
    "%s: refused",
    async (_, read) => {
      expect(scriptRealmOut(byGlobalSymbol(read))).toBe("10");
      expect(await refusal(byGlobalSymbol(read), runnerOptions())).toMatch(/Symbol/);
    },
    SLOW,
  );

  it.each([
    [
      "through a `with` over the global object",
      `var S = (function () { var Symbol = 1; with (globalThis) { return Symbol; } })();`,
    ],
    ["as a key of Date.prototype", `var S = { toPrimitive: Object.getOwnPropertySymbols(Date.prototype)[0] };`],
  ])(
    "%s: stops at run time",
    async (_, read) => {
      await abortsAtRunTime(byGlobalSymbol(read), runnerOptions(), undefined, scriptRealmOut);
    },
    SLOW,
  );

  it(
    "a program that names only the global one reads @@toPrimitive",
    async () => {
      const source = `var o = {}; o[Symbol.toPrimitive] = function () { return 9; }; var out = String(o + 1);`;
      await agreesWithNode(source, true, runnerOptions(), scriptRealmOut);
    },
    SLOW,
  );
});
