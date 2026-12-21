// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

it(
  "preserves registry identity across growth without interning local or well-known symbols",
  () =>
    agrees(`
var lookup = Symbol.for, key = Symbol.keyFor, first = lookup("key0"), local = Symbol("key0");
var o = {}, out = "";
o[first] = 17;
for (var i = 0; i < 35; i++) {
 var s = lookup("key" + i);
 if (key(s) !== "key" + i || s === local || s === Symbol("key" + i)) throw 1;
}
out = [first === lookup("key" + 0), o[lookup("key0")], key(local) === undefined,
  key(Symbol.iterator) === undefined, key(lookup()) === "undefined", key(lookup("")) === "",
  lookup("__proto__") === lookup("__proto__"), lookup(42) === lookup("42")].join("|");`),
  180000,
);

it(
  "coerces once before a reentrant lookup and rejects invalid arguments",
  () =>
    agrees(`
var calls = 0, inside, out = "";
var outer = Symbol.for({toString:function(){calls++; inside=Symbol.for("nested"); return "nested";}});
out = String(calls) + "|" + (outer === inside);
try { Symbol.for(Symbol("x")); } catch (e) { out += "|" + e.name; }
try { Symbol.keyFor({toString:function(){calls++;return "nested";}}); } catch (e) { out += "|" + e.name; }
try { Symbol.keyFor(); } catch (e) { out += "|" + e.name; }
try { Symbol.for({toString:function(){throw 17;}}); } catch (e) { out += "|" + e; }
out += "|" + calls;`),
  180000,
);

it(
  "honors replaced methods while saved builtins retain registry access",
  () =>
    agrees(`
var saved = Symbol.for, get = Symbol.keyFor;
var original = saved("x");
Symbol.for = function() { return "other"; };
Symbol.keyFor = function() { return "replaced"; };
var out = [Symbol.for("x"), Symbol.keyFor(original), saved("x") === original, get(original)].join("|");`),
  180000,
);
