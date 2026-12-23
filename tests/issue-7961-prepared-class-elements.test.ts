// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7961 — on the standalone Prepared path a class defines every method and accessor it holds: on its prototype or,
// when static, on its constructor's function object (§15.7.14 step 29), under an identifier, string, numeric or
// literal computed key; a member binds default and pattern parameters in its entry, as a function does (#7926,
// #7928); a class expression's members are units whatever their parameters. What a member's entry does not bind is
// refused at select, by name. Each compile takes seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

it.each([
  [
    "direct defaults in methods throw only for undefined arguments",
    `var count=0, b=42;
 class C { m(a=b,b){count++;return a;} static s(a=a){count++;return a;} }
 var c=new C(),log="";
 try{c.m(undefined,1);}catch(e){log+=e.name;}
 try{C.s();}catch(e){log+=e.name;}
 var out=log+"|"+c.m(null,2)+"|"+C.s(0)+"|"+count;`,
  ],
  [
    "base and derived constructors each retain their own actual argument list",
    `var out = "";
class Base { constructor(x) { out += [arguments.length,x,arguments[1]].join(","); } }
class Child extends Base { constructor() {
  out += [arguments.length,arguments[0],arguments[1]].join(",") + "|";
  super(1,2);
  out += "|" + arguments[1];
} }
new Child(3,4);`,
  ],
  [
    "ordinary methods see omitted and surplus arguments before defaults",
    `class C {
  m(a = 1) { return arguments.length + ":" + a; }
  static read(x = arguments[2], y = arguments[3], z) { return [x,y,z,arguments.length].join(","); }
}
var c = new C();
var out = c.m() + "|" + c.m(undefined, 2) + "|" + C.read(undefined,undefined,"third","fourth");`,
  ],
  [
    "method arguments do not alias strict parameters",
    `var C = class {
  m(x = 3) { arguments[0] = 8; x = 4; return [arguments[0],x,arguments.length].join(","); }
};
var out = new C().m() + "|" + new C().m(1);`,
  ],
  [
    "static methods are non-enumerable own properties of the constructor, called with it as `this`",
    `class C { static m(a) { return this === C ? a + 1 : -1; } static twice(a) { return this.m(a) * 2; } n() { return 2; } }
var d = Object.getOwnPropertyDescriptor(C, "m");
var construct = "none";
try { new C.m(); } catch (e) { construct = e.constructor.name; }
var out = C.m(1) + "," + C.twice(1) + "|" + d.enumerable + d.writable + d.configurable + "|" + C.m.name + C.m.length;
out += "|" + Object.keys(C).length + Object.getOwnPropertyNames(C).join() + "|" + new C().n() + typeof C.prototype.m;
out += "|" + construct + C.m.hasOwnProperty("prototype");`,
  ],
  [
    "accessors are defined on the prototype and the constructor; a getter and a setter share one property",
    `var log = "";
class C {
  constructor() { this._x = 1; }
  get x() { return this._x; }
  set x(v) { this._x = v * 2; return 9; }
  static get s() { return "s"; }
  static set t(v) { C.u = v; }
  set z(v) { log += "a" + v; }
  get z() { return 4; }
  set z(v) { log += "b" + v; }
}
var c = new C(); var assigned = (c.x = 4); C.t = 7; c.z = 1;
var d = Object.getOwnPropertyDescriptor(C.prototype, "x");
var out = c.x + "|" + C.s + "|" + C.u + "|" + typeof d.get + typeof d.set + d.enumerable + d.configurable;
out += "|" + d.get.name + "," + d.set.name + d.get.length + d.set.length + "|" + Object.getOwnPropertyDescriptor(C, "s").set;
out += "|" + c.z + log + "|" + Object.keys(c).join() + assigned;`,
  ],
  [
    "a later element replaces an earlier one of its key, in source order, as a method or an accessor",
    `class C { m() { return 1; } get m() { return 2; } get n() { return 3; } n() { return 4; } static get s() { return 5; } static s() { return 6; } }
var m = Object.getOwnPropertyDescriptor(C.prototype, "m");
var n = Object.getOwnPropertyDescriptor(C.prototype, "n");
var out = new C().m + typeof m.get + ("value" in m) + "|" + new C().n() + typeof n.get + n.writable + n.enumerable + "|" + C.s();`,
  ],
  [
    "string, numeric and literal computed keys; a static element may replace the constructor's `name` and `length`",
    `class C {
  ["a"]() { return 1; } [2]() { return 2; } static ["s t"]() { return 3; } get ["g"]() { return 4; }
  'q r'() { return 5; } 0x10() { return 6; } static name() { return 7; } static get length() { return 8; }
}
var c = new C();
var out = c.a() + "|" + c[2]() + "|" + C["s t"]() + "|" + c.g + "|" + c["q r"]() + c[16]() + "|" + C.name() + C.length;
out += "|" + Object.getOwnPropertyNames(C.prototype).join() + "|" + Object.getOwnPropertyNames(C).join();
out += "|" + c[2].name + C["s t"].name;`,
  ],
  [
    "members bind default and pattern parameters in their entry, left to right",
    `var log = "";
function tick(v) { log += v; return v; }
class C {
  constructor(a = tick(1), { b = tick(2) } = {}) { this.s = a + b; }
  m([x, y = x] = [3], z) { return x + y + (z || 0); }
  static s({ p, q: [r] }, d = p) { return p + r + d; }
  set v([a, b]) { log += a + b; }
}
var c = new C(); c.v = [1, 2];
var out = c.s + "|" + new C(5, { b: 6 }).s + "|" + c.m() + "|" + c.m([1, 2], 7) + "|" + C.s({ p: 1, q: [2] });
out += "|" + log + "|" + C.length + c.m.length + C.s.length;`,
  ],
  [
    "a class expression's members with parameters that are not simple; nested literals are dispatched arguments",
    `var C = class {
  constructor(a = 1) { this.a = a; }
  m([[x, y] = [4, 5]], { p: { q } = { q: 6 } }) { return x + y + q + this.a; }
  static s([a, { b }]) { return a + b; }
};
var D = class Named { static n(a = 2) { return a; } get g() { return 9; } };
var c = new C();
var out = c.m([[7, 8]], {}) + "|" + c.m([], { p: { q: 1 } }) + "|" + C.s([1, { b: 2 }]) + "|" + new C(3).m([[1, 1]], {});
out += "|" + D.n() + new D().g + D.name + C.name;`,
  ],
  [
    "a class expression in a block, an object literal, an array literal or an argument list has member units",
    `function pass(c) { return c; }
if (true) { var B = class { constructor(a) { this.a = a; } get g() { return this.a + 1; } }; }
var o = { C: class { m() { return 3; } static s() { return 4; } } };
var list = [class { set v(x) { this.w = x * 2; } }];
var A = pass(class { static get s() { return 6; } m(a = 7) { return a; } });
var l = new list[0](); l.v = 5;
var out = new B(1).g + "|" + new o.C().m() + o.C.s() + "|" + l.w + "|" + A.s + new A().m();`,
  ],
  [
    "a BigInt literal key is its decimal value, as a property key and as the function's name",
    `class C { 1n() { return 7; } static 0x10n() { return 8; } get 3n() { return 9; } }
var c = new C();
var out = c[1]() + "|" + C[16]() + c[3] + "|" + Object.getOwnPropertyNames(C.prototype).join() + "|" + c[1].name + C[16].name;`,
  ],
  [
    "a closure in a member's parameters reads a parameter nothing writes, or shadows a written one",
    `class C {
  m(a, f = () => a) { return f(); }
  static s({ b }, g = function () { return b; }) { return g(); }
  n(a, f = (a) => a) { a = 2; return f(5) + a; }
}
var out = new C().m(1) + "|" + C.s({ b: 2 }) + "|" + new C().n(1);`,
  ],
  [
    "a setter's nested pattern collects an object rest element",
    `class C { set v({ a: { x, ...b } }) { this.w = x + ":" + Object.keys(b).join() + b.y; } }
var c = new C();
c.v = { a: { x: 1, y: 2, z: 3 } };
var out = c.w;`,
  ],
])("%s", async (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);

it.each([
  [
    "a nested TDZ read",
    "class C { m(a = b + 1, b) { return a; } }\nnew C().m(1, 2);",
    "has a parameter that reads a binding in its TDZ",
  ],
  [
    "a parameter closure reading a parameter the body writes",
    "class C { m(a, f = () => a) { a = 2; return f(); } }\nnew C().m(1);",
    "has a closure in its parameters that shares a written parameter",
  ],
  [
    "a parameter closure writing a parameter",
    "class C { m({ a }, { f = function () { a++; } } = {}) { f(); return a; } }\nnew C().m({ a: 1 });",
    "has a closure in its parameters that shares a written parameter",
  ],
  [
    "a parameter closure reading a parameter a body `var` initializes",
    "class C { m(a, f = () => a) { var a = 2; return f() + a; } }\nnew C().m(1);",
    "has a closure in its parameters that shares a written parameter",
  ],
  [
    "a body function named as a defaulted parameter",
    "class C { m(a = 1) { function a() {} return typeof a; } }\nnew C().m();",
    "has a function declaration named as a parameter of a list that is not simple",
  ],
  [
    "a generator returning its arguments object",
    "class C { *m(a = 1) { return arguments; } }\nnew C().m();",
    "has an `arguments` use",
  ],
  ["`static constructor`", "class C { static constructor() {} }\nnew C();", "has a static method named `constructor`"],
  ["a static async generator method", "class C { static async *g() {} }\nnew C();", "has an async method"],
  ["a private accessor", "class C { get #x() { return 1; } }\nnew C();", "has a private name"],
])(
  "refuses %s at select",
  async (_label, source, detail) => expect(await refusal(source, runnerOptions())).toContain(detail),
  SLOW,
);
