// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it(
  "converts code units, including lone surrogates, and preserves malformed escapes",
  () =>
    agreesWithNode(
      `
var out = "";
function pair(s) { return escape(s) + "|" + escape(unescape(s)); }
out += pair("a@*_+-./ ~\\xFF\\u0100\\ud800");
out += pair("%uD83D%uDE00%2f%00%u0g00%a%U0030");
out += escape() + unescape() + escape(null) + unescape(42);
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "evaluates trailing arguments before string conversion",
  () =>
    agreesWithNode(
      `
var out = "", order = "";
function mark() { order += "a"; }
var x = { toString: function() { order += "s"; return "x y"; } };
var encoded = escape(x, mark());
out = order + ":" + encoded + ":" + unescape(encoded);
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "preserves local functions",
  () =>
    agreesWithNode(
      `
function run() { function escape(v) { return "own" + v; } return escape(" "); }
var out = run();
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it.each(["escape", "unescape"])(
  "resolves %s before evaluating arguments and observes later replacement and deletion",
  async (name) => {
    await agreesWithNode(
      `
var g = globalThis, out = "", original = ${name};
function replace() { g.${name} = function(value) { return "own" + value; }; return "%20"; }
out += ${name}(replace());
out += ${name}("!");
delete g.${name};
try { out += ${name}("x"); } catch (e) { out += e.name; }
out += original("%20");
`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  },
  180000,
);

it(
  "uses the string hint exactly once and propagates abrupt conversion",
  () =>
    agreesWithNode(
      `
var out = "", token = {};
var x = { [Symbol.toPrimitive]: function(hint) { out += hint; return " "; } };
var y = { [Symbol.toPrimitive]: function(hint) { out += hint; throw token; } };
var s = escape(x);
out += s;
try { unescape(y); } catch (e) { out += e === token; }
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "supports a codec obtained from the global object",
  () =>
    agreesWithNode(
      `
var g = globalThis, f = g.escape, u = g["unescape"];
var out = f("a b") + "|" + u("%20") + "|" + g.escape(" ");
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
