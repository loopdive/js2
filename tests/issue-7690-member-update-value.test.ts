// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7690 — a member update or compound assignment used as a value on the Prepared lane (`lowerValueUpdate` and
// `lowerCompoundAssignmentValue` in src/ir/from-ast.ts, through the statement form's read-modify-write): prefix yields
// the new value, postfix ToNumeric of the old one, `op=` the operator's result; the receiver and the key are evaluated
// once and before the RHS, with one `[[Get]]` and one `[[Set]]`. Every program asserts node's answer (must return) and a
// wrong one (must throw). `**=` and a logical assignment refuse by name; the ordinary pipeline claims none of it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile as compileOrdinary } from "../src/index.js";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;

/** `[label, body]`: a script that assigns `out`. */
const PROGRAMS: readonly (readonly [string, string])[] = [
  // §13.4.2-13.4.5: postfix yields ToNumeric(old) (the number 5 for "5"), prefix the new value.
  [
    "prefix and postfix on a script-var object, named and computed, number and numeric string",
    `function id(v) { return v; }
var o = { a: 1, b: 1, c: "5", d: "5", e: 10 }; var k = "e";
var r1 = ++o.a; var r2 = o.b++; var r3 = ++o.c; var r4 = o.d--; var r5 = o[k]--; var r6 = id(--o[k]);
var out = r1 + "," + typeof r2 + r2 + "," + typeof r3 + r3 + "," + typeof r4 + r4 + "," + o.d + "," + r5 + "," + r6 +
  "," + o.a + "," + o.b + "," + o.e;`,
  ],
  [
    "on this and on a parameter: argument, condition, for update, comma operand",
    `function id(v) { return v; }
function P() { this.pos = 0; this.n = 0; }
P.prototype.scan = function () {
  var s = "";
  for (; this.pos < 3; this.pos++) s += this.pos;
  for (; this.pos < 6; ++this.pos) s += "p";
  if (++this.n > 0) s += "c";
  if (this.n++ === 1) s += "d";
  return s + "|" + id(this.pos += 2) + "|" + (this.pos -= 1, this.pos) + "|" + (this.n++, this.n);
};
function g(p) { return id(p.x++) + "," + id(++p.x) + "," + (p.x *= 3) + "," + (p["x"] -= 1); }
var out = new P().scan() + ";" + g({ x: 1 });`,
  ],
  [
    "op= yields the operator's result: -=, += on numbers and on strings",
    `var o = { s: "a", n: 1, m: 10 }; var k = "m";
var a = (o.s += "b"); var b = (o.n += 2); var c = (o[k] -= 3); var d = (o.n += "z");
var out = a + "," + typeof b + b + "," + c + "," + d + "," + o.s + o.n + o.m;`,
  ],
  [
    "on a function-local array's element: the index once, an out-of-bounds element",
    `function g() {
  var a = [1, 2, 3]; var i = 0;
  var r = a[i++]++; var s = (a[1] += 0.5); var t = ++a[2]; var u = a[5]--;
  return r + "," + s + "," + t + "," + u + "," + i + "," + a[0] + "," + a[1] + "," + a[2];
}
var out = g();`,
  ],
  // The counters are members: a closure's write of a script var is not this slice's.
  [
    "receiver call and key expression once, one get and one set, receiver and key before the RHS",
    `var c = { recv: 0, key: 0, gets: 0, sets: 0, store: 5, log: "" };
var o = {
  get x() { c.gets++; c.log += "get;"; return c.store; },
  set x(v) { c.sets++; c.log += "set;"; c.store = v; }
};
function r() { c.recv++; c.log += "recv;"; return o; }
function key() { c.key++; c.log += "key;"; return "x"; }
function rhs() { c.log += "rhs;"; return 10; }
var a = r()[key()]++;
var b = ++r().x;
var d = (r()[key()] += rhs());
var out = a + "," + b + "," + d + "," + c.recv + "," + c.key + "," + c.gets + "," + c.sets + "," + c.store + "," +
  c.log;`,
  ],
];

describe("#7690 — a member update or compound assignment as a value", () => {
  // The runner's options: a test262 script writes values its lib types do not admit (`o.n += "z"` on a number).
  it.each(PROGRAMS)("%s", async (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);

  it.each([
    ["**=", "var o = { x: 2 }; var y = (o.x **= 2);", "dynamic compound **= of"],
    ["&&=", "var o = { x: 2 }; var y = (o.x &&= 3);", "binary operator '&&=' is capability-deferred"],
  ])(
    "refuses %s as a value by name",
    async (_label, source, reason) => {
      expect(await refusal(source)).toContain(reason);
    },
    SLOW,
  );

  // No new JS-host work: the ordinary pipeline does not claim a member update as a value, on either target.
  it.each([undefined, "standalone" as const])(
    "the ordinary pipeline (target %s) compiles a member update as a value with no post-claim error",
    async (target) => {
      const result = await compileOrdinary("export function f(o: any): number { return o.x++ + (o.y += 2); }", {
        ...(target ? { target } : {}),
        trackFallbacks: true,
      });
      expect(result.success).toBe(true);
      expect(result.irPostClaimErrors ?? []).toEqual([]);
    },
    SLOW,
  );
});
