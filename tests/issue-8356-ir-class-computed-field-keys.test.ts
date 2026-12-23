// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8356 — on the standalone Prepared path an instance field's computed key is evaluated and converted once, where the
// class is evaluated, in element order with the class's other keys (§15.7.10), and every construction defines the
// field under that key: the class's record holds it (`realm-record.ts`), per evaluation of the class. Each compile
// takes seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  refusal,
  runnerOptions,
  runPrepared,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

it.each([
  [
    "keys are evaluated once at the definition, in element order; initializers run at each construction",
    `var log = "", s = Symbol("s"), o = { toString() { log += "T"; return "obj"; } };
function key(v) { log += v; return v; }
class C {
  [key("a")] = (log += "A", 1);
  static [key("b")] = (log += "B", 2);
  [key("c")]() {}
  [s] = function () {};
  [key(1) + 1] = () => 1;
  plain = 5;
  [o];
}
var defined = log, c = new C(), d = new C();
var out = [defined, log, c.a, C.b, c[2](), c[s].name, c[2].name, Object.keys(c).join("."), "obj" in d].join();`,
  ],
  [
    "the key is the definition's, whatever its expression reads later; each evaluation of a class has its own",
    `var k = "x", count = 0;
var C1 = class { [k] = ++count; };
k = "y";
var C2 = class { [k] = ++count; static [k + "s"] = 9; };
var a = new C1(), b = new C2(), a2 = new C1();
k = "z";
class B { constructor() { this.base = 1; } }
class D extends B { [k] = this.base + 1; constructor() { super(); this.own = this.z; } }
class E extends D { ["e" + k] = 3; }
k = "later";
var e = new E();
var out = [Object.keys(a), Object.keys(b), Object.keys(a2), a.x, b.y, a2.x, C2.ys, e.z, e.own, e.ez,
  Object.keys(e).join(".")].join();`,
  ],
  [
    "a key that throws aborts the definition; a key is converted to a property key once",
    `var r = [], n = 3.5, X, conversions = 0, o = { toString() { conversions++; return "o"; } };
function boom() { throw new RangeError("k"); }
try { X = class { [boom()] = 1; }; r.push("defined"); } catch (e) { r.push(e.constructor.name, typeof X); }
var N = class { [n] = 1; [-0] = 2; [o] = 3; [null] = 4; };
var a = new N(), b = new N();
var out = r.join() + "|" + Object.keys(a).join(".") + "|" + conversions + (b.o + b["3.5"] + b[0] + b["null"]);`,
  ],
  [
    "a function written as the key is a closure of the code around the class: its source text names the field",
    `var k = 1;
class C { [() => k] = 2; static [function () {}] = 3; }
function make() { return class { [() => 4] = 5; }; }
var out = [Object.keys(new C()), C["function () {}"], Object.keys(new (make())())].join("|");`,
  ],
  [
    // §7.3.32 DefineField step 7: CreateDataPropertyOrThrow(receiver), whatever object the base constructor returned.
    "a computed key on the object a base constructor returns: a frozen one, a String object, a Proxy",
    `var r = [], trap = [], k = "x", l = "length";
class P { constructor(a) { return a; } }
class F extends P { [k] = 1; }
class L extends P { [l] = 9; }
function attempt(f) { try { r.push(f()); } catch (e) { r.push(e.constructor.name); } }
var s = new String("");
attempt(() => new F({}).x);
attempt(() => new F(Object.freeze({})).x);
attempt(() => new F(s).x);
attempt(() => new L(s).length);
var p = new Proxy({}, { defineProperty(t, key, d) { trap.push(key, d.value); return Reflect.defineProperty(t, key, d); } });
attempt(() => new F(p).x);
var out = r.concat(trap).join();`,
  ],
  [
    // #8329: the initializers are closures there, which take the record of their evaluation as the units do.
    "a nested class: keys once per definition, in element order with the static ones, one record per evaluation",
    `function f(n) {
  var l = [];
  class C {
    [(l.push("k1"), "a" + n)] = l.push("v1"); static [(l.push("k2"), "s" + n)] = l.push("v2");
    [Symbol.iterator] = 3; ["f" + n] = () => n;
  }
  var c = new C(); new C();
  return [l.join("/"), c["a" + n], C["s" + n], c["f" + n](), c["f" + n].name, c[Symbol.iterator]].join();
}
function g(P, n) {
  class D extends P { [n + "d"] = this.b; constructor() { super(); this.z = this[n + "d"]; } }
  class E extends P { [n + "e"] = this.b + 1; }
  return [new D().z, new E()[n + "e"], Object.keys(new D()).join("/")].join();
}
class B { b = 4; }
var out = [f(1), f(2), g(B, "x"), g(B, "y")].join();`,
  ],
])("%s", async (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);

it(
  "aborts instead of overwriting a character of a String object under a computed key",
  async () => {
    const source = `var k = "0";
class P { constructor(a) { return a; } }
class D extends P { [k] = "q"; }
try { new D(new String("ab")); } catch (e) {}`;
    await abortsAtRunTime(
      source,
      runnerOptions(),
      "an own-property operation on a String object with a key that may be an index",
    );
  },
  SLOW,
);

it(
  "evaluates the key of an auto-accessor without an initializer in a class nothing reads, and none of an erased field",
  async () => {
    // §15.7.14 step 27: every ClassElement is evaluated, and with it its ClassElementName; TypeScript erases `declare`.
    const source = `var log = [];
class C { static accessor [(log.push("static"), "x")]; accessor [(log.push("instance"), "y")]; }
class D { [(log.push("field"), "a")] = 1; declare [(log.push("erased"), "b")]: number; declare readonly [(log.push("erased"), "c")] = log.push("initializer"); }
log.push(Object.keys(new D()));
if (log.join() !== "static,instance,field,a") throw new Error(log.join());`;
    expect(await runPrepared(source, { ...runnerOptions(), fileName: "test.ts" })).toBe("returned");
  },
  SLOW,
);

it.each([
  [
    "a field's computed key that makes a function",
    "class C { [(() => 'x')()] = 1; }\nnew C();",
    "has a computed key that makes a function",
  ],
  [
    "an auto-accessor beside a computed key",
    "var k = 'x';\nclass C { [k] = 1; accessor p = 2; }\nnew C();",
    "an auto-accessor",
  ],
])(
  "refuses %s at select",
  async (_label, source, detail) => expect(await refusal(source, runnerOptions())).toContain(detail),
  SLOW,
);
