// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
afterEach(() => vi.restoreAllMocks());

it(
  "preserves global function identity and descriptors across object environments",
  () =>
    agreesWithNode(
      `
var out = "", a = parseInt, b = parseFloat, c = eval, d = isFinite, f = isNaN;
out += a === parseInt;
out += a !== b;
out += typeof c;
out += c === eval;
out += d !== f;
out += a.name + a.length + b.name + b.length + c.name + c.length + d.name + d.length + f.name + f.length;
out += Object.getPrototypeOf(a) === Function.prototype;
var scope = {parseInt: 42, isFinite: 17};
with (scope) { out += parseInt; out += isFinite; out += b === parseFloat; }
out += parseInt === a;
out += globalThis.parseInt === a;
var g = globalThis;
g.parseInt = 87;
out += parseInt;
delete g.parseInt;
out += typeof parseInt;
try { out += parseInt; } catch (e) { out += e.name; }
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "retains local shadowing",
  () =>
    agreesWithNode(
      `
var out = "";
function local(parseInt) { return parseInt; }
out += local(13);
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "retains direct number parser calls",
  () =>
    agreesWithNode(
      `
var out = "";
out += parseFloat("3.5");
out += parseInt("19", 10);

`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "recognizes global function properties without a constructor reference",
  () =>
    agreesWithNode(
      `var g = globalThis, f = g["parseInt"];
var out = typeof f + ":" + f.name + ":" + f.length;`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  120000,
);

// The realm leaves out the property of a name that a script declares, and (#9347) keeps the one of a name that a script
// calls where code may write it: the write or delete aborts by name.
it.each([
  `var isNaN = 4; out = globalThis.isNaN;`,
  `var eval = 1; g.eval = 6; out = eval;`,
  `var isNaN = 4; out = Object.getOwnPropertyDescriptor(g, "isNaN").value;`,
  `g.parseInt = function () { return "mine"; }; out = parseInt("5");`,
  `delete g.isNaN; try { out = isNaN(1); } catch (e) { out = e.name; }`,
  `Object.defineProperty(g, "isNaN", { value: function () { return "mine"; } }); out = isNaN(1);`,
  `g["parse" + "Float"] = function () { return "mine"; }; out = parseFloat("1");`,
  // (#9347) The value read keeps the property there.
  `var c = parseInt; g["parse" + "Int"] = function () { return "mine"; }; out = parseInt("5");`,
  `var c = parseInt; delete g["parse" + "Int"]; try { out = parseInt("5"); } catch (e) { out = e.name; }`,
  `var c = parseInt; Object.defineProperty(g, "parse" + "Int", { value: c.bind(null, "7") }); out = parseInt("5");`,
  // Number's complete row holds the same functions for `Number.parseInt` and `Number.parseFloat`.
  `Object.assign(g, { parseInt: function () { return "mine"; } }); out = parseInt("5");`,
  `g.parseInt = function () { return "mine"; }; Object.getOwnPropertyNames(Number); out = parseInt("5");`,
  `var parseInt = 3; Object.getOwnPropertyNames(Number); out = typeof g.parseInt;`,
])(
  "does not answer a global function another binding or a write may hide: %s",
  async (source) => {
    await abortsAtRunTime(`var out, g = globalThis;\n${source}`, runnerOptions(), undefined, freshRealmOut);
  },
  120000,
);

it(
  "keeps the other global functions beside a name a script declares or calls",
  () =>
    agreesWithNode(
      `var isNaN = 4, g = globalThis;
var out = typeof g.parseInt + isNaN + isFinite(3) + typeof g.isFinite + (g.parseFloat === parseFloat);`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  120000,
);

// (#9347) `define` may write any key of the global object, so a write of a called name aborts, not its read.
it(
  "keeps the property of a function that a script calls beside a write of an unknown key",
  () =>
    agreesWithNode(
      `var g = globalThis, copy = {};
function define(object, key, value) { Object.defineProperty(object, key, { value: value, configurable: true }); }
define(g, "mi" + "ne", 1);
copy.parse = parseInt;
var out = [parseInt("12px", 10), copy.parse === g.parseInt, parseFloat("2"), g.mine,
  copy.parse.name, "parseInt" in g, typeof Object.getOwnPropertyDescriptor(g, "parseFloat").value].join();`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  120000,
);

// (#9071) The call finds the function the property holds where it runs.
it(
  "calls what a write of eval stored",
  () =>
    agreesWithNode(
      `var g = globalThis; g.eval = function (text) { return "mine" + text; }; var out = eval("1+1");`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  120000,
);
