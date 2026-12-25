// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8857 — the constructors of sloppy code allocate compact records, and a named site remembers the shape it read last.
// Every row reads one site before and after the change that must not be missed, and is checked against node.
import { describe, expect, it } from "vitest";
import type { Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { ORDINARY_INSTANCES } from "./helpers/ordinary-instances.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

// A String object and three fields in a row: what a module needs before it holds compact records.
const SEED = `${ORDINARY_INSTANCES}
function Seed(n) { this.label = "new"; this.amount = n; this.done = false; }
if (new Seed(new String("text")).amount.length !== 4) throw "seed";`;

// Three constructors with one key at two slots, one chain of three prototypes, one method at every level.
const CLASSES = `var out = "";
${SEED}
function put(v) { out += String(v) + ";"; }
function A(x, y) { this.x = x; this.y = y; }
A.prototype.name = function () { return "A" + this.x; };
A.prototype.deep = function () { return "deep" + this.y; };
function B(z, x, y) { A.call(this, x, y); this.z = z; }
function Link() {}
Link.prototype = A.prototype;
B.prototype = new Link();
B.prototype.mid = function () { return "mid" + this.z; };
function C(x) { this.w = 1; this.x = x; }
function LinkB() {}
LinkB.prototype = B.prototype;
C.prototype = new LinkB();
C.prototype.name = function () { return "C" + this.x + this.w; };
function getX(o) { return o.x; }
function setX(o, v) { o.x = v; return o.x; }
function name(o) { return o.name(); }
function deep(o) { return o.deep; }
function mid(o) { return o.mid; }
function all(o) { put([getX(o), name(o), typeof deep(o), typeof mid(o)].join()); }
function warm() {
  var each = [new A(1, 2), new B(3, 4, 5), new C(6)];
  for (var i = 0; i < 6; i++) all(each[i % 3]);
  for (var j = 0; j < 3; j++) { all(each[0]); all(each[1]); all(each[2]); }
  return each;
}
var each = warm(), a = each[0], b = each[1], c = each[2];
`;

const ROWS: readonly (readonly [string, string])[] = [
  ["one site reads records of three shapes", ``],
  [
    "a method is replaced, deleted and added again on the prototype that holds it",
    `A.prototype.name = function () { return "new" + this.x; };
all(a); all(b); all(c);
delete A.prototype.deep;
all(a); all(b); all(c);
A.prototype.deep = 5;
all(a); all(b); all(c);
delete C.prototype.name;
all(c); all(c);`,
  ],
  [
    "a prototype on the way to the holder gains, loses and regains the property",
    `put(deep(c) === A.prototype.deep); put(deep(c) === A.prototype.deep);
B.prototype.deep = "shadow";
put(deep(c)); put(deep(c)); put(deep(b)); put(typeof deep(a));
delete B.prototype.deep;
put(typeof deep(c)); put(typeof deep(c));
B.prototype.deep = "again";
put(deep(c)); put(deep(c));
C.prototype.deep = "near";
put(deep(c)); put(deep(c)); put(deep(new C(9)));`,
  ],
  [
    "objects of one shape have different prototypes",
    `var old = A.prototype;
A.prototype = { name: function () { return "fresh" + this.x; }, mid: 1 };
var next = new A(7, 8);
for (var i = 0; i < 3; i++) { all(a); all(next); all(next); all(a); }
A.prototype = B.prototype;
all(new A(1, 1)); all(next); all(new A(2, 2));
A.prototype = old; all(new A(3, 3)); all(a);
C.prototype = null; put(typeof mid(new C(3))); put(getX(new C(3))); put(typeof mid(c));`,
  ],
  [
    "a data property becomes an accessor and back, on the object and on its prototype",
    `var reads = 0;
Object.defineProperty(a, "x", { get: function () { reads++; return "got" + this.y; }, set: function (v) { this.y = v; }, configurable: true });
put(getX(a)); put(getX(a)); put(setX(a, 9)); put(a.y); put(reads);
Object.defineProperty(a, "x", { value: 11, writable: true });
put(getX(a)); put(setX(a, 12));
Object.defineProperty(A.prototype, "deep", { get: function () { return "deep of " + this.x; }, configurable: true });
put(deep(a)); put(deep(b)); put(deep(c)); put(deep(c));`,
  ],
  [
    "an own property shadows an inherited one, and is deleted again",
    `a.name = function () { return "own"; };
all(a); all(new A(1, 1));
delete a.name;
all(a); all(a);
c.deep = null; put(deep(c)); c.deep = undefined; put(deep(c)); delete c.deep; put(typeof deep(c));`,
  ],
  [
    "an inherited value is null, then undefined, a number, deleted and an accessor",
    `A.prototype.deep = null;
for (var i = 0; i < 3; i++) { put(deep(a)); put(deep(b)); put(deep(c)); }
A.prototype.deep = undefined; put(deep(a)); put(deep(c)); A.prototype.deep = 4; put(deep(a)); put(deep(c));
A.prototype.deep = null; put(deep(a)); delete A.prototype.deep; put(deep(a)); put(deep(c));
A.prototype.deep = null; put(deep(a));
Object.defineProperty(A.prototype, "deep", { get: function () { return "got" + this.x; } }); put(deep(a)); put(deep(c));`,
  ],
  [
    "an assignment shadows inherited data, but not a read-only property or a setter",
    `function N(k) { this.k = k; }
N.prototype.left = null; N.prototype.deep = 1;
function grow(o, v) { o.left = v; o.deep = v; return Object.keys(o).join("") + o.left + o.deep; }
var n1 = new N(1); put(grow(n1, 5)); put(grow(n1, 6)); put(grow(new N(2), 7)); put(N.prototype.left); put(N.prototype.deep);
Object.defineProperty(N.prototype, "left", { writable: false }); put(grow(new N(3), 8)); put(grow(n1, 9));
Object.defineProperty(N.prototype, "deep", { set: function (v) { put("set" + v + Object.keys(this).join()); }, get: function () { return "g"; } });
put(grow(new N(4), 10)); put(grow(n1, 11));
delete A.prototype.deep; Object.defineProperty(A.prototype, "deep", { value: 3, writable: false }); c.deep = 4; put(c.deep); b.deep = 5; put(b.deep);`,
  ],
  [
    "deleted, frozen, read-only and non-extensible objects",
    `delete a.x; put(getX(a)); put(setX(a, 5)); put(Object.keys(a).join());
Object.freeze(b); put(setX(b, 77)); put(b.x);
Object.defineProperty(c, "x", { writable: false }); put(setX(c, 78));
var p = new A(1, 2); Object.preventExtensions(p); p.q = 1; put(p.q); put(setX(p, 3)); put(Object.keys(p).join());
var s = new A(1, 2); Object.seal(s); put(delete s.x); put(setX(s, 4));`,
  ],
  [
    "objects that change shape after construction, and one wider than a record",
    `var g = new A(1, 2);
g.x = "s"; g.extra = 3; put(getX(g)); g["dy" + "n"] = 4; put(getX(g)); put(Object.keys(g).join());
for (var i = 0; i < 12; i++) { g["k" + i] = i; put(getX(g)); }
all(g); put(setX(g, 1)); put(Object.keys(g).length);
function Late(f) { if (f) this.x = 1; this.y = 2; if (!f) this.x = 3; }
Late.prototype = A.prototype;
for (var k = 0; k < 4; k++) all(new Late(k % 2));`,
  ],
  [
    "a site meets primitives, arrays, functions, null and undefined",
    `var mixed = ["text", 5, true, [1, 2], getX, { x: 1 }, a];
String.prototype.x = "on string"; Number.prototype.x = "on number"; getX.x = "on function";
for (var r = 0; r < 2; r++) for (var i = 0; i < mixed.length; i++) put(getX(mixed[i]));
for (var n = 0; n < 2; n++) {
  try { put(getX(n ? null : undefined)); } catch (e) { put(e instanceof TypeError); }
  try { setX(n ? null : undefined, 1); } catch (e) { put(e instanceof TypeError); }
}
put(getX(a));`,
  ],
  [
    "constants on an object or a function in a variable, with the variable and the constants changing",
    `var Way = { UP: 1, DOWN: 2 };
function Level(v) { this.v = v; }
Level.max = new Level(3);
Level.over = function (l, r) { return l.v > r.v; };
function way() { return Way.UP; }
function max() { return Level.max.v; }
function over(l, r) { return Level.over(l, r); }
for (var i = 0; i < 3; i++) put([way(), max(), over(new Level(i), Level.max)].join());
Way.UP = 5; put(way()); Way = { UP: "new" }; put(way()); put(way());
delete Way.UP; put(way()); Way.UP = 6; put(way());
Object.defineProperty(Way, "UP", { get: function () { return "got"; } }); put(way()); put(way());
Level.max = new Level(8); put(max()); Level.over = function () { return "changed"; }; put(over(1, 2));
Level = { max: { v: "other" }, over: function () { return "object"; } }; put(max()); put(over(1, 2));
var held = 1; function readHeld() { return held; } put(readHeld()); held = 2; put(readHeld()); held = undefined; put(readHeld());`,
  ],
  [
    "one property is copied to another of the same object",
    `function T(p, q) { this.p = p; this.q = q; }
T.prototype.shift = function () { this.p = this.q; this.q = this.r; };
var t = new T(1, 2); t.shift(); put(t.p); put(t.q); t.r = 5; t.shift(); t.shift(); put(t.p); put(Object.keys(t).join());
Object.defineProperty(t, "q", { get: function () { return "g"; }, set: function (v) { put("set" + v); } });
t.shift(); put(t.p);`,
  ],
  [
    "constructors called without new, with a replacement object, with no field and as a method",
    `function S(v) { if (!(this instanceof S)) return new S(v); this.v = v; }
put(S(4).v); put(new S(5).v);
function R(v) { this.v = v; if (v > 1) return { v: "replaced" }; }
put(new R(1).v); put(new R(2).v);
function E() {} E.prototype.m = function () { return "m"; };
function m(o) { return o.m; }
var e = new E(); put(m(e)()); put(m(e)()); e.m = 1; put(m(e)); put(typeof m(new E()));
function G(v) { this.gv = v; return this; }
var host = { G: G }; put(host.G(3) === host); put(host.gv); G(6); put(globalThis.gv);
put(G.call("s", 7).gv); put(typeof G.call(1, 7)); put(new G(8).gv);`,
  ],
];

describe("#8857 named sites of sloppy compact records", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => {
      const program = CLASSES + source;
      await agreesWithNode(program, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it(
    "(#9022) the program answers the same without its site caches",
    async () => {
      const program = CLASSES + ROWS[1]![1];
      // The first check is the literal fields of a constructor.
      const options = { ...runnerOptions(), forcedMisses: { every: 1, first: 1 } };
      const siteCaches = async (compiled: Test262CompileOptions) =>
        (await compileAfterRpc(program, { ...compiled, emitWat: true })).wat!.match(/\(global \$\S*propertySite\S*/g) ??
        [];
      expect(await siteCaches(runnerOptions())).not.toEqual([]);
      expect(await siteCaches(options)).toEqual([]);
      await agreesWithNode(program, true, options, freshRealmOut);
    },
    SLOW,
  );

  it(
    "a sloppy method opens with one receiver call, and its constructors allocate records",
    async () => {
      const result = await compileAfterRpc(CLASSES, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const wat = result.wat!;
      const added = ["__sloppy_receiver", "__create_compact_record", "__fill_property_site", "__fill_owner_site"];
      expect(watFunctionNames(wat)).toEqual(expect.arrayContaining(added));
      expect(watCallTargets(wat, wat).filter((name) => name === "__bind_this")).toHaveLength(1);
      expect(watCallTargets(wat, wat).filter((name) => name === "__sloppy_receiver").length).toBeGreaterThan(5);
    },
    SLOW,
  );

  it(
    "a named read of a sloppy `this` is one Get, whether it is an object or a function",
    async () => {
      const source = `function solo() { return this.k; } solo.k = 2; solo.self = solo;
var out = solo.call({ k: 1 }) + "|" + solo.self() + "|" + solo.call([]) + "|" + solo.call("s");`;
      await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
      const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      const wat = result.wat!;
      const reads = watFunctionNames(wat)
        .filter((name) => /\bsolo\b/.test(name))
        .map((name) =>
          watCallTargets(wat, watFunction(wat, name)).filter((target) => target.endsWith("js.object.get")),
        );
      expect(reads.flat()).toHaveLength(1);
    },
    SLOW,
  );

  it(
    "a program with receiver layouts has no site cache, so its sloppy constructors allocate ordinary objects",
    async () => {
      const names = Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ");
      const result = await compileAfterRpc(`${CLASSES}\n(function (o) { ${names} })({});`, {
        ...runnerOptions(),
        emitWat: true,
      });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const functions = watFunctionNames(result.wat!);
      expect(functions).toContain("__bind_this");
      for (const name of ["__sloppy_receiver", "__create_compact_record", "__fill_property_site"])
        expect(functions).not.toContain(name);
    },
    SLOW,
  );

  it(
    "a program whose `new` sites mostly call unknown constructors allocates ordinary objects",
    async () => {
      const forwarding = `var make = { create: function () { return function () { this.init.apply(this, arguments); }; } };
var ns = {}; ns.V = make.create(); ns.V.prototype = { x: 0, init: function (x) { this.x = x; } };
var v = new ns.V(1), w = new ns.V(2), u = new ns.V(3); if (v.x + w.x + u.x !== 6) throw 1;`;
      const result = await compileAfterRpc(`${SEED}\n${forwarding}`, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      expect(watFunctionNames(result.wat!)).not.toContain("__create_compact_record");
    },
    SLOW,
  );

  it(
    "a program without a constructor call has no site cache",
    async () => {
      const result = await compileAfterRpc(`var o = { x: 1 }; if (o.x !== 1) throw 1;`, {
        ...runnerOptions(),
        emitWat: true,
      });
      expect(watFunctionNames(result.wat!)).not.toContain("__fill_property_site");
    },
    SLOW,
  );
});
