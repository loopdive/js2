// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8880 — a program whose `Symbol` is a binding of its own (`var Symbol = root.Symbol`, lodash) holds no Symbol value, so
// its objects convert as in a program that does not spell the name. Each program is checked against node in a fresh
// realm; the last ones reach the realm's Symbol all the same and must stop, never answer as if there were none.
import { describe, expect, it } from "vitest";
import {
  abortBodies,
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
/** The function's own `Symbol` is `value`; `body` appends to `out`. */
const own = (value: string, body: string) => `var out = "";\n(function (Symbol) {\n${body}\n})(${value});`;

describe("#8880 — conversions in a program with a `Symbol` of its own", () => {
  it.each([
    ["the first statement converts", `let Symbol = 3;\nvar out = "" + {} + Symbol;`],
    [
      "every hint takes valueOf and toString in the specification's order, left before right",
      own(
        "1",
        `function made(n, v) {
  return {
    get valueOf() { out += "g" + n; return function () { out += "c" + n; return v; }; },
    get toString() { out += "t" + n; return function () { return "s" + n; }; },
  };
}
out += made(1, {}) + made(2, 5);
out += made(3, 1) < made(4, 2);
out += made(5, 1) > made(6, 2);
out += made(7, 1) == Symbol;
out += made(8, 3) * 2;
out += \`\${made(9, 1)}\` + String(made("a", 1));
var keyed = {}; keyed[made("b", 1)] = 1; out += Object.keys(keyed);`,
      ),
    ],
    [
      "inherited, replaced, deleted and uncallable methods",
      own(
        "1",
        `function Base() {} Base.prototype.valueOf = function () { return 4; };
function Derived() {} Derived.prototype = new Base();
var d = new Derived();
out += (d + Symbol) + (d * 2) + (d == 4) + (d < 5) + \`\${d}\`;
d.valueOf = null; out += d + "|";
d.toString = 1; try { out += d + ""; } catch (e) { out += e instanceof TypeError; }
delete d.valueOf; out += d + "";
delete Base.prototype.valueOf; delete d.toString; out += d;`,
      ),
    ],
    [
      "a throwing method and one that answers objects only, in a loop with finally",
      own(
        "1",
        `var values = [{ valueOf: function () { throw 7; } }, { valueOf: function () { return {}; }, toString: function () { return []; } }, [Symbol, [2]]];
for (var i = 0; i < 3; i++) { try { out += values[i] + ""; } catch (e) { out += e instanceof TypeError ? "TypeError" : e; } finally { out += ";"; } }`,
      ),
    ],
    [
      "a Date, whose default hint is string, beside a function and an error",
      own(
        "1",
        `var d = new Date(5);
function f() {} f.valueOf = function () { return 4; };
out += typeof (d + Symbol) + (d - 1) + (d == String(d)) + (f * 2) + new Error("m");`,
      ),
    ],
    [
      "members named like the protocols are ordinary properties",
      own(
        `{ toPrimitive: "@@toPrimitive", toStringTag: "tag", hasInstance: "has" }`,
        `var o = {};
o[Symbol.toPrimitive] = function () { return "wrong"; };
o[Symbol.toStringTag] = "wrong";
function F() {} F[Symbol.hasInstance] = function () { return true; };
out += o + "|" + Object.prototype.toString.call(o) + "|" + ({} instanceof F) + (new F() instanceof F) + "|" + JSON.stringify({ a: o });`,
      ),
    ],
    [
      "a `Symbol` of a catch clause, a class and a named function",
      `var out = "";
try { throw { toString: function () { return "c"; } }; } catch (Symbol) { out += Symbol; }
(function () { class Symbol {} out += new Symbol() + Symbol.name; })();
(function Symbol(n) { out += n ? n + Symbol(0) : {}; return "r"; })([1, {}]);`,
    ],
    [
      "lodash's tag of a value, where the environment has no Symbol",
      own(
        "undefined",
        `var tagKey = Symbol ? Symbol.toStringTag : undefined, tagOf = Object.prototype.toString;
function baseGetTag(value) { return tagKey && tagKey in Object(value) ? "raw" : tagOf.call(value); }
out += [{}, [], new Date(0), 1, "", null, undefined, baseGetTag].map(baseGetTag);`,
      ),
    ],
  ])("%s", (_name, source) => agreesWithNode(source, true, runnerOptions(), freshRealmOut), SLOW);

  it.each([
    ["a member of the global object", "g.Symbol", "var g = this;"],
    ["a member of globalThis", "globalThis.Symbol", ""],
  ])(
    "stops where the program reaches the realm's Symbol through %s",
    async (_name, symbol, before) => {
      const converts = `var o = {}; o[Symbol.toPrimitive] = function () { return "p"; }; out += o;`;
      await abortsAtRunTime(`${before}${own(symbol, converts)}`, runnerOptions(), undefined, freshRealmOut);
    },
    SLOW,
  );

  it(
    "converts by the realm's Symbol where a property descriptor reaches it",
    async () => {
      const reached = `var R = Object.getOwnPropertyDescriptor(globalThis, "Symbol").value;`;
      const converts = `var o = {};
o[R.toPrimitive] = function (hint) { return hint; }; o[R.toStringTag] = "tag";
function F() {} Object.defineProperty(F, R.hasInstance, { value: function () { return true; } });
out += o + Object.prototype.toString.call(o) + (1 instanceof F) + Symbol;`;
      await agreesWithNode(reached + own("1", converts), true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it(
    "refuses a read of the realm's `Symbol` beside a binding of the same name",
    async () => {
      const source = (key: string) => `function f(Symbol) { return Symbol; }
function g() { var o = {}; o[${key}] = function () { return "p"; }; return o + f(1); }
var out = "fine";`;
      expect(await abortBodies(source("Symbol.toPrimitive"), runnerOptions())).toEqual([
        expect.stringMatching(/^g: .*identifier "Symbol" is not in scope/),
      ]);
      expect(await refusal(`var Symbol = Symbol || {};\nvar out = "" + { a: Symbol };`, runnerOptions())).toMatch(
        /script var 'Symbol' binds the global's existing Symbol/,
      );
    },
    SLOW,
  );
});
