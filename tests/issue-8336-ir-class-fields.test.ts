// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8336 — on the standalone Prepared path a class's public fields are defined by units of the class's own: its
// instance initializer, which [[Construct]] runs before a base constructor's code and where `super(…)` returns in a
// derived one, and its static initializer, which runs once every element exists and the class's binding holds it. Each
// unit is strict and sees the class's scope with a `this`, nothing of the constructor's. A field is an own data
// property made by [[DefineOwnProperty]], so no inherited setter runs. An instance field's computed key, a private
// name, an auto-accessor, a `super` or direct `eval` in an initializer and a static block stay refused at select. Each
// compile takes seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { ts } from "../src/ts-api.js";
import { buildIrUnitInventory } from "../src/ir/identity.js";
import { buildIrPlanningIdentityContext } from "../src/ir/planning-identity.js";
import { createPreparedSourceMapProjector } from "../src/ir/prepared-program/program-source.js";
import { sourceInput } from "./helpers/typed-program-fixtures.js";
import { agreesWithNode, refusal, runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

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
])("%s", async (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);

it.each([
  ["an instance field's computed key", "var k = 'x';\nclass C { [k] = 1; }\nnew C();", "evaluates a computed key"],
  ["a private field", "class C { #x = 1; }\nnew C();", "has a private name"],
  ["an auto-accessor", "class C { accessor x = 1; }\nnew C();", "has an auto-accessor"],
  [
    "a super property in an initializer",
    "class B { m() {} }\nclass C extends B { x = super.m(); }\nnew C();",
    "has a `super` reference in a field initializer",
  ],
  ["a direct eval in an initializer", "class C { x = eval('1'); }\nnew C();", "eval"],
  [
    "a field's computed key that makes a function",
    "class C { static [(() => 'x')()] = 1; }",
    "has a computed key that makes a function",
  ],
  ["a static block", "class C { static x = 1; static { C.x = 2; } }", "static block"],
])(
  "refuses %s at select",
  async (_label, source, detail) => expect(await refusal(source, runnerOptions())).toContain(detail),
  SLOW,
);

it(
  "links a derived class whose heritage is the first value its startup chunk makes",
  async () => {
    // A chunk of module-init holds 16 statements that run code, so `Q` opens the second one, with value id 0.
    const fill = Array.from({ length: 14 }, (_, index) => `log.push(${index});`).join("\n");
    const body = `var log = [];\nclass P { m() { return 7; } static s() { return 8; } }\n${fill}\nclass Q extends P {}\nvar out = new Q().m() + "," + Q.s();`;
    await agreesWithNode(body, true, runnerOptions());
  },
  SLOW,
);

it(
  "compiles an unread class whose private fields and auto-accessors have no initializer",
  async () =>
    expect(await runPrepared("class C { #x; static #y; accessor z; static accessor w; }", runnerOptions())).toBe(
      "returned",
    ),
  SLOW,
);

it("gives a class's field initializers units of their own, which a source map projects", () => {
  const text = "class C { x = 1; static y = 2; constructor() {} }\nclass D { m() {} }\nnew C();";
  const { sourceFiles, entrySource, checker } = sourceInput({ "./entry.ts": text });
  const units = (classInitializerUnits: boolean) =>
    buildIrUnitInventory(sourceFiles, { entrySource, checker, classInitializerUnits });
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
