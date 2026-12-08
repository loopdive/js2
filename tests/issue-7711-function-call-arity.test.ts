// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7711 — Function.prototype.call with any number of arguments after `thisArg` on the Prepared path: `call` passes
// the caller's argument vector after `thisArg` through the dispatcher over a vector, as `apply` and a bound function
// do, so no arity cap remains.
//
// Each program computes `out` and is checked against node in a fresh realm, with a wrong answer that must throw
// (tests/helpers/prepared-node-agreement.ts). Sub-checks are batched: each compile costs ~20 s.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#7711 — Function.prototype.call with any number of arguments agrees with node", () => {
  it.each([
    [
      "0 to 6 arguments after thisArg, fewer and more than the parameters, arguments.length",
      `var f = function (a, b, c, d) { return this.v + ":" + arguments.length + ":" + a + b + c + d; };
var o = { v: "o" };
var out = f.call(o) + "|" + f.call(o, 1) + "|" + f.call(o, 1, 2) + "|" + f.call(o, 1, 2, 3) + "|"
  + f.call(o, 1, 2, 3, 4) + "|" + f.call(o, 1, 2, 3, 4, 5) + "|" + f.call(o, 1, 2, 3, 4, 5, 6);`,
    ],
    [
      "a prototype method passing its this and its own fields on",
      `function fna(node, type, pos, loc) { node.type = type; node.end = pos; node.loc = loc; return node; }
function P() { this.e = 5; this.l = null; }
P.prototype.fin = function (node, type) { return fna.call(this, node, type, this.e, this.l); };
var n = new P().fin({ type: "" }, "Program");
var out = n.type + n.end + String(n.loc);`,
    ],
    [
      "call held as a value, call of call and call bound to a function, with more than three arguments",
      `var f = function (a, b, c, d, e) { return this.v + a + b + c + d + e; }; var c = Function.prototype.call;
var bc = Function.prototype.call.bind(f);
var out = String(c.call(f, { v: 1 }, 2, 3, 4, 5, 6)) + "|"
  + String(Function.prototype.call.call(f, { v: 0 }, 1, 2, 3, 4, 5)) + "|" + String(bc({ v: 2 }, 1, 2, 3, 4, 5));`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});
