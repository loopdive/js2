// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8336 — on the standalone Prepared path a class's public fields are defined by units of the class's own: its
// instance initializer, which [[Construct]] runs before a base constructor's code and where `super(…)` returns in a
// derived one, and its static initializer, which runs once every element exists and the class's binding holds it. Each
// unit is strict and sees the class's scope with a `this`, nothing of the constructor's. A field is an own data
// property made by [[DefineOwnProperty]], so no inherited setter runs. An
// auto-accessor and a `super` or direct `eval` in an initializer stay refused at select. Each compile takes seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { ts } from "../src/ts-api.js";
import { buildIrUnitInventory } from "../src/ir/identity.js";
import { buildIrPlanningIdentityContext } from "../src/ir/planning-identity.js";
import { createPreparedSourceMapProjector } from "../src/ir/prepared-program/program-source.js";
import { sourceInput } from "./helpers/typed-program-fixtures.js";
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
    "instance fields of a class without a constructor: own data properties in order, `this` in an initializer",
    `class C { x = 1; y; 'z' = this.x + 1; 3 = "n"; f = () => this.x; g = function () {}; m() { return this.x; } }
var c = new C(), d = Object.getOwnPropertyDescriptor(c, "y");
var out = [c.x, String(c.y), c.z, c[3], c.f(), c.g.name, c.f.name, c.m(), Object.keys(c).join("."),
  d.writable && d.enumerable && d.configurable, "x" in C.prototype, new C().f === c.f].join();`,
  ],
  [
    // (#8369) Number vectors: an array a field's initializer or a static block reads is captured, not local.
    "an array and a counter of the function around the class, which its initializers and static block change",
    `function make() {
  var a = [], own = [], n = 0;
  a.push(1);
  class C { x = a.push(n += 2); y = a[0] + a.length; static { var s = []; s.push(4); a.push(s[0]); this.z = s[0] + s.length; } }
  for (var i = 0; i < 3; i++) { own.push(i * 2); new C(); }
  var c = new C();
  return [c.x, c.y, C.z, n, a.join("."), own[2] + own.length];
}
class T { static { var t = []; for (var i = 0; i < 3; i++) t.push(i); T.sum = t[0] + t[1] + t[2]; T.missing = t[3]; } }
function bare(p) { var s = 0; s += 2; p += 4; class Q { v = s; x = p; static y = s; } return [new Q().v, new Q().x, Q.y]; }
var out = [make(), T.sum, T.missing, make(), bare(5)].join("|");`,
  ],
  [
    "a base constructor defines its fields before it binds a parameter; a derived one where super() returns",
    `var log = [];
class B { constructor(a = log.push("param")) { log.push("body"); this.b = 1; } p = log.push("field"); }
class D extends B { q = this.b + 1; }
class E extends B { r = 7; constructor() { log.push("pre"); super(); log.push("post" + this.r); } }
class F extends E { s = this.r + 1; }
var d = new D(), e = new E(), f = new F();
var out = log.join() + "|" + [d.q, e.r, f.s, Object.keys(f).join(".")].join();`,
  ],
  [
    "a field is defined, not assigned: no inherited setter runs, and a frozen object refuses it",
    `var r = [];
class S { set x(v) { r.push("setter"); } }
class T extends S { x = 3; }
r.push(new T().x, Object.prototype.hasOwnProperty.call(new T(), "x"));
class P { constructor() { return Object.freeze({}); } }
class Q extends P { z = 1; }
try { new Q(); } catch (e) { r.push(e.constructor.name); }
var out = r.join();`,
  ],
  [
    // An initializer unit's roots are expressions, for the program's one proof of Object.create (#8372) too.
    "Object.create(null) in an instance and a static field's initializer",
    `class C { a = Object.create(null); static s = Object.create(null); m() { return Object.create(null); } }
var c = new C(), p = Object.getPrototypeOf;
c.a.x = 1;
var out = [p(c.a) === null, c.a.x, new C().a.x, p(C.s) === null, p(c.m()) === null].join();`,
  ],
  [
    "static fields: defined after the methods, in order, with the class as `this` and its binding initialized",
    `var k = "kk", log = "";
class C {
  static [(log += "1", k)] = (log += "3", 1);
  static [(log += "2", "m")]() {}
  static self = C; static n = C.kk + this.kk; static [k + "f"] = function () {}; static a = () => this; static u;
}
var d = Object.getOwnPropertyDescriptor(C, "u");
var out = [log, C.kk, C.self === C, C.n, C.kkf.name, C.a() === C, Object.keys(C).join("."),
  d.writable && d.enumerable && d.configurable, "u" in C && C.u === undefined].join();`,
  ],
  [
    "new.target in an initializer is undefined; a class expression's fields; a static field named as a function's own",
    `var D = class { static x = new.target; y = new.target; constructor() { this.nt = new.target; } };
var d = new D();
class N { static name = "own"; static length = 7; }
var out = [String(D.x), String(d.y), d.nt === D, N.name, N.length].join();`,
  ],
  [
    "an initializer sees the class's scope, not the constructor's parameters, locals or `catch` binding",
    `var x = "outer", w = "unwritten", e = "outerE";
class A { y = x; f = () => x; t = typeof local; z = (w = "written"); constructor(x, w) { let local = 1; this.p = x + w; } }
class B { constructor(v) { this.v = v; } }
class D extends B { y = x; g = e; constructor(x) { let v = 2; try { throw 1; } catch (e) { super(x + v + e); } } }
var a = new A("param", "!"), d = new D("p");
var out = [a.y, a.f(), a.t, a.z, w, a.p, d.y, d.g, d.v].join();`,
  ],
  [
    "a constructor that never mentions `this`, base and derived, and one super() per branch",
    `class A { x = 1; constructor() {} }
class B extends A { y = this.x + 1; constructor(c) { if (c) super(); else { super(); } } }
var out = [new A().x, new B(true).y, new B(false).y].join();`,
  ],
  [
    "initializers, computed keys and heritage are strict code in a sloppy script",
    `var r = [], frozen = Object.freeze({ p: 1 });
function attempt(f) { try { f(); r.push("none"); } catch (e) { r.push(e.constructor.name); } }
class I { x = (frozen.p = 2); }
class U { x = (undeclared1 = 2); }
class T { static x = (function () { return this === undefined; })(); }
attempt(() => new I()); attempt(() => new U());
try { var S = class { static x = (frozen.p = 2); }; r.push("none"); } catch (e) { r.push(e.constructor.name); }
try { var K = class { static [(frozen.p = 2)] = 1; }; r.push("none"); } catch (e) { r.push(e.constructor.name); }
try { var M = class { [(frozen.p = 2)]() {} }; r.push("none"); } catch (e) { r.push(e.constructor.name); }
try { var H = class extends (frozen.p = 2, Object) {}; r.push("none"); } catch (e) { r.push(e.constructor.name); }
r.push(T.x, frozen.p);
var out = r.join();`,
  ],
  [
    // §7.3.32 DefineField step 7: CreateDataPropertyOrThrow(receiver), whatever object the base constructor returned.
    "a derived class's fields on the object its base constructor returns: ordinary, frozen, a String object, a Proxy",
    `var r = [], trap = [];
class P { constructor(a) { return a; } }
class F extends P { x = 1; }
class L extends P { length = 9; }
function attempt(f) { try { r.push(f()); } catch (e) { r.push(e.constructor.name); } }
var s = new String("ab"), plain = {};
attempt(() => new F(plain) === plain && plain.x);
attempt(() => new F(Object.freeze({})).x);
attempt(() => new F(s).x + s.length);
attempt(() => new L(s).length);
var p = new Proxy({}, { defineProperty(t, k, d) {
  trap.push(k, d.value, d.writable, d.enumerable, d.configurable);
  return Reflect.defineProperty(t, k, d);
} });
attempt(() => new F(p).x);
attempt(() => new F(new Proxy({}, { defineProperty() { return false; } })).x);
var out = r.concat(trap).join();`,
  ],
  [
    // #8329: closures of the code around the class, each evaluation's its own.
    "a nested class's fields over the bindings of its function, which they read and write; the class's name and `this`",
    `var r = [];
function glob(a) { return a * 3; }
function f(n) {
  let k = n; var v = 0;
  function inner(b) { return glob(b) + 1; }
  class C { x = k++; y = this.x + 1; a = () => this.y; g = inner(glob(1)); z = v++; static s = k * 2; static self = C; }
  var c = new C(); new C();
  return [c.x, c.y, c.a(), c.g, C.s, C.self === C, k, v, c.a.name].join("/");
}
r.push(f(1), f(5));
function loop() {
  var cs = [];
  for (var j = 0; j < 3; j++) { let i = j; cs.push(class { v = i; static w = i * 2; }); }
  return cs.map(function (c) { return new c().v + ":" + c.w; }).join("/");
}
r.push(loop());
class O { m(y) { class I { p = y; q = class { r = y + 1; }; } var i = new I(); return i.p + new i.q().r; } f = class In { s = In; }; }
var o = new O(), F = o.f;
r.push(o.m(2), new F().s === F, new O().f === F);
class M { p = "p"; go() { var self = this; class I { q = self.p + "q"; r() { return self.p + this.q; } } return new I().r(); } }
r.push(new M().go());
function abrupt() { try { class A { static x = (() => { throw new TypeError("t"); })(); } } catch (e) { return e.message; } }
r.push(abrupt());
var out = r.join();`,
  ],
  [
    "a nested derived class's fields: after super(), implicit and explicit, in a constructor of an outer derived class",
    `var r = [];
class B { constructor(o) { if (o) return o; } b = 1; }
function f(P) {
  var log = [], o = {};
  class D extends P { d = (log.push("d"), this.b); constructor(o) { log.push("a"); super(o); log.push("c", this.d); } }
  class E extends P { e = this.b; static n = E.name; }
  class F extends D { f = this.d; }
  new D(o);
  return [log.join("/"), "d" in o, new E().e, E.n, Object.keys(new F()).join(".")].join();
}
r.push(f(B));
function g(B) {
  class P { p = 1; constructor() { class Q extends B { q = 2; constructor() { super(); this.z = this.q; } } this.k = new Q(); } }
  class R extends P { r = this.k.z; constructor() { super(); class N extends B { constructor() { super(); } } this.n = Object.keys(new N()).join(); } }
  return [new R().r, new R().p, new R().n].join();
}
r.push(g(B));
var out = r.join();`,
  ],
])("%s", async (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);

it(
  "aborts instead of overwriting a character of a String object the base constructor returned",
  async () => {
    const source = `class P { constructor(a) { return a; } }
class D extends P { 0 = "q"; }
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
  "defines nothing for a TypeScript `declare` or `abstract` field and evaluates none of its keys",
  async () => {
    const source = `var n = 0;
class B { x = 5; }
class C extends B { declare x: number; declare [(n = 1, "k")]: number; own = 1; }
class S { static declare y: number; static declare [(n = 2, "k")]: number; }
class U { declare x: number; }
abstract class A { abstract z: number; abstract [(n = 3, "q")]: number; abstract accessor v: number; w = 1; }
class D extends A { z = 2; q = 3; v = 4; }
var out = [new C().x, Object.keys(new C()), "y" in S, "k" in S, Object.keys(new U()).length, Object.keys(new D()), n].join();
if (out !== "5,x,own,false,false,0,w,z,q,v,0") throw new Error(out);`;
    expect(await runPrepared(source, { ...runnerOptions(), fileName: "test.ts" })).toBe("returned");
  },
  SLOW,
);

it(
  "runs no initializer of an erased field: instance, static, in a derived class, in a class nothing reads",
  async () => {
    const source = `var n = 0;
function f() { n += 1; return 1; }
class C { declare readonly x = 1; declare y = f(); }
class S { static declare readonly y = "s"; }
class M { static declare readonly y = f(); static z = 1; declare readonly x = 1; w = 2; constructor() {} }
class B { x = 5; }
class D extends B { declare readonly x = 1; }
class U { declare readonly x = 1; static declare readonly y = f(); }
var E = class { static declare readonly y = "s"; a = 1; };
var out = [Object.keys(new C()).length, "y" in S, Object.keys(M), Object.keys(new M()), new D().x, "y" in E, n].join();
if (out !== "0,false,z,w,5,false,0") throw new Error(out);`;
    expect(await runPrepared(source, { ...runnerOptions(), fileName: "test.ts" })).toBe("returned");
  },
  SLOW,
);

it.each([
  ["an auto-accessor", "class C { accessor x = 1; }\nnew C();", "has an auto-accessor"],
  [
    "a super property in an initializer",
    "class B { m() {} }\nclass C extends B { x = super.m(); }\nnew C();",
    "has a `super` reference in a field initializer",
  ],
  ["a direct eval in an initializer", "class C { x = eval(String(Math.random())); }\nnew C();", "eval"],
  [
    "a field's computed key that makes a function",
    "class C { static [(() => 'x')()] = 1; }",
    "has a computed key that makes a function",
  ],
])(
  "refuses %s at select",
  async (_label, source, detail) => expect(await refusal(source, runnerOptions())).toContain(detail),
  SLOW,
);

it(
  "compiles an unread class whose auto-accessors have no initializer",
  async () => expect(await runPrepared("class C { accessor z; static accessor w; }", runnerOptions())).toBe("returned"),
  SLOW,
);

it("gives a class's field initializers units of their own, which a source map projects", () => {
  const text = "class C { x = 1; static y = 2; constructor() {} }\nclass D { m() {} }\nnew C();";
  const { sourceFiles, entrySource, checker } = sourceInput({ "./entry.ts": text });
  const units = (classValues: boolean) => buildIrUnitInventory(sourceFiles, { entrySource, checker, classValues });
  const initializerKinds = ["class-instance-initializer", "class-static-initializer"];
  const inventory = units(true);
  const made = inventory.terminalUnits.filter((unit) => initializerKinds.includes(unit.kind));
  expect(made.map((unit) => unit.kind).sort()).toEqual(initializerKinds);
  expect(units(false).allUnits.some((unit) => initializerKinds.includes(unit.kind))).toBe(false);

  const node = entrySource.statements[0] as ts.ClassDeclaration;
  const identity = buildIrPlanningIdentityContext(inventory);
  const initializers = identity.classInitializersByDeclaration.get(node)!;
  const owner = (member: ts.ClassElement) =>
    identity.unitByUnitId.get(identity.unitIdByDeclaration.get(member)!)!.terminalOwnerId;
  expect(node.members.slice(0, 2).map(owner)).toEqual([initializers.instance, initializers.static]);

  const projector = createPreparedSourceMapProjector(sourceFiles, inventory, {
    kind: "capture-source-map",
    sources: sourceFiles.map((sourceFile) => ({
      sourceFile,
      projection: { originalText: sourceFile.text, analyzedText: sourceFile.text, stages: [] },
    })),
  });
  expect(projector.project((node.members[0] as ts.PropertyDeclaration).initializer!).kind).toBe("source");
});

it("gives an erased field's initializer a unit in the ordinary pipeline only, which compiles it", async () => {
  const text = 'class C { static declare readonly y = "s"; }\nexport const has = () => ("y" in C ? 1 : 0);';
  const { sourceFiles, entrySource, checker } = sourceInput({ "./entry.ts": text });
  const kinds = (classValues: boolean) =>
    buildIrUnitInventory(sourceFiles, { entrySource, checker, classValues }).allUnits.map(({ kind }) => kind);
  expect(kinds(true)).not.toContain("class-static-field-initializer");
  expect(kinds(false)).toContain("class-static-field-initializer");
  const result = await compile(text, { fileName: "entry.ts", target: "standalone" });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
});
