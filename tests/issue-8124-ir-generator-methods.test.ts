// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8124 — sync generator methods on the Prepared path: a class method's unit, which leads with its function object,
// and an object literal method's closure run the entry (parameters, patterns, defaults, `this`) at the call and hand
// the bound values to the generator body unit of #8123. A body the generator producer or the native frame would refuse
// at build refuses by name at its lowering.
import { describe, expect, it } from "vitest";

import { abortBodies, agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
const probes = `function t(f) { try { return String(f()); } catch (e) { return "E:" + e.constructor.name; } }
`;

describe("#8124 generator methods on the Prepared path", () => {
  it(
    "a class method: lazy, the entry at the call, its receiver, written parameters and patterns",
    async () =>
      agreesWithNode(
        `${probes}var log = 0;
class C {
  *m(a, b = 2) { log = log * 10 + a; a = a + b; yield a; yield this; }
  static *s([x]) { yield x; yield this; }
}
var c = new C();
var it = c.m(1); var out = log + "|";
out += it.next().value + "," + log + "," + (it.next().value === c) + "," + it.next().done + "|";
out += t(function () { C.s(null); return "called"; }) + "," + C.s([7]).next().value + "|";
var s = C.s([0]); s.next(); out += (s.next().value === C) + "|";
var o = {}; var r = C.prototype.m.call(o, 5); r.next(); out += (r.next().value === o) + "|";
var [x, y] = C.s([4]); out += x + "," + (y === C);`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a class method's function object: own prototype per class evaluation, no [[Construct]], attributes",
    async () =>
      agreesWithNode(
        `${probes}var ms = [];
for (var i = 0; i < 2; i++) ms.push(class { *m(q, r = 1) {} }.prototype.m);
class D { *g() {} }
var d = Object.getOwnPropertyDescriptor(D.prototype, "g");
var out = [
  ms[0] !== ms[1],
  ms[0].prototype !== ms[1].prototype,
  Object.getPrototypeOf(ms[1]()) === ms[1].prototype,
  ms[0].name + ms[0].length,
  t(function () { return new D.prototype.g(); }),
  d.enumerable + "/" + d.writable + "/" + d.configurable,
  D.prototype.g.hasOwnProperty("prototype"),
  typeof D.prototype.g,
].join();`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "an object literal method: entry at the call, receiver, own prototype, no [[Construct]], iteration",
    async () =>
      agreesWithNode(
        `${probes}var log = 0;
var o = { *m(a, [b] = [3]) { log = log + a; yield a + b; yield this; } };
var it = o.m(1); var out = log + "|";
out += it.next().value + "," + log + "," + (it.next().value === o) + "|";
out += t(function () { o.m(1, null); return "called"; }) + "|";
out += (Object.getPrototypeOf(o.m(1)) === o.m.prototype) + "," + t(function () { return new o.m(); }) + "|";
out += Object.getOwnPropertyDescriptor(o, "m").enumerable + "," + o.m.name + o.m.length + "|";
var p = { *g() { yield 5; yield 6; } };
var [x, y] = p.g(); out += x + y;`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a body the producer cannot represent refuses by name: an object method's owner aborts, a class method's program refuses",
    async () => {
      // (#8348) An inner closure is held, (#8595) and a computed string; a comparison of strings is a plain i32.
      const body = `*m() { yield "a" === "b"; }`;
      const program = `function outer() { var o = { ${body} }; return 0; }
var out = "ok";`;
      await agreesWithNode(program, true, runnerOptions());
      expect(await abortBodies(program, runnerOptions())).toEqual([
        "outer: ir/from-ast: outer__closure_0__generator: the generator producer cannot represent its body",
      ]);
      expect(await refusal(`class C { ${body} }`)).toContain(
        "C_m__generator: the generator producer cannot represent its body",
      );
    },
    SLOW,
  );
});
