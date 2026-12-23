// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8860 — on the Prepared path a write to a primitive whose prototype the program holds is OrdinarySet with a receiver
// that is no object. Each program computes `out`; a fresh realm of node evaluates the same source for the answer, as the
// programs change Object.prototype.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;
const THROWN = `function thrown(f) { try { f(); return "none"; } catch (e) { return e.name; } }
`;

it.each([
  [
    "a sloppy write under a built-in method's key is ignored",
    `function E() {}
E.prototype.toString = function () { return "E"; };
var s = Symbol("x"), b = 5n;
s.toString = 0; s.valueOf = 0; b.toString = 0; b.valueOf = 0;
var out = [s.toString(), s.valueOf() === s, b.toString(), b.valueOf() === 5n].join();`,
  ],
  [
    "the same for a number and a string",
    `var P = Number.prototype, Q = String.prototype, n = 5, t = "ab";
n.toString = 0; n.valueOf = 0; t.slice = 0; t.length = 9; t[7] = "x";
var out = [n.toString(), n.valueOf(), t.slice(1), t.length, t[7]].join();`,
  ],
  [
    "a setter gets the primitive, or its object in sloppy code",
    `var log = [], kinds = [Symbol, BigInt, Number, String, Boolean];
for (var i = 0; i < kinds.length; i++)
  Object.defineProperty(kinds[i].prototype, "p", { set: function (v) { "use strict"; log.push(typeof this, v); } });
Object.defineProperty(BigInt.prototype, "q", { set: function (v) { log.push(typeof this, v); } });
var s = Symbol(), b = 5n, n = 1, t = "a", u = true;
s.p = 1; b.p = 2; n.p = 3; t.p = 4; u.p = 5; b.q = 6;
var out = log.join();`,
  ],
  [
    "a setter on Object.prototype is found too, and what it throws passes through",
    `Object.defineProperty(Object.prototype, "r", { set: function () { throw new RangeError(); }, configurable: true });
var P = Symbol.prototype, s = Symbol(), n = 4;
var out = [thrown(function () { s.r = 0; }), thrown(function () { n.r = 0; })].join();`,
  ],
  [
    "strict code throws where no setter takes the value",
    `Object.defineProperty(Number.prototype, "g", { get: function () { return 7; } });
Object.defineProperty(Number.prototype, "ro", { value: 1 });
Symbol.prototype.k = 1;
var s = Symbol("d"), b = 5n, n = 4;
var out = [thrown(function () { "use strict"; s.toString = 0; }), thrown(function () { "use strict"; s.k = 0; }),
  thrown(function () { "use strict"; s.description = "e"; }), thrown(function () { s.description = "e"; }),
  thrown(function () { "use strict"; b.absent = 0; }), thrown(function () { "use strict"; n.g = 1; }),
  thrown(function () { n.g = 1; }), thrown(function () { "use strict"; n.ro = 1; }), s.description, s.k, n.g].join();`,
  ],
  [
    "an index the string owns shadows a setter on the chain; one past its end does not",
    `var log = [];
Object.defineProperty(String.prototype, "0", { set: function () { log.push("own"); } });
Object.defineProperty(Object.prototype, "1", { set: function () { log.push("own"); }, configurable: true });
Object.defineProperty(Object.prototype, "3", { set: function () { log.push("past"); }, configurable: true });
function put(target) { target[0] = "z"; }
var s = "abc"; s[0] = "z"; s["1"] = "y"; s[3] = "w"; put(s);
var out = [s, thrown(function () { "use strict"; s[0] = "z"; }), thrown(function () { "use strict"; s[4] = "z"; }),
  log.join()].join();`,
  ],
])("%s", async (_, source) => agreesWithNode(THROWN + source, true, runnerOptions(), freshRealmOut), SLOW);
