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

// Three constructors with one key at two slots, one chain of three prototypes, one method at every level. `held` keeps the
// accessors from being inlined: a copy at each call would be a site of its own, which reads once and remembers nothing.
const CLASSES = `${ORDINARY_INSTANCES}
var out = "";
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
var getX = held(function (o) { return o.x; }), setX = held(function (o, v) { o.x = v; return o.x; });
var name = held(function (o) { return o.name(); });
var deep = held(function (o) { return o.deep; }), mid = held(function (o) { return o.mid; });
function held(f) { return f; }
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
    "the prototype of an object, and of a prototype on the way to the holder, is exchanged",
    `Object.setPrototypeOf(a, { name: function () { return "other"; }, mid: 1 });
all(a); all(new A(7, 8)); all(a);
Object.setPrototypeOf(a, A.prototype); all(a);
function far(o) { return o.far; }
Object.prototype.far = "root"; put(far(c)); put(far(b)); put(far(c));
var before = deep(c); put(before === deep(c)); put(deep(new C(1)) === before); put(deep(new C(1)) === before);
Object.setPrototypeOf(B.prototype, { name: function () { return "other B"; }, deep: 3, far: "near" });
put(deep(new C(1))); put(deep(new C(1)));
put(deep(c)); put(deep(c)); put(far(c)); all(b); all(c); all(new B(1, 2, 3)); all(a);
Reflect.setPrototypeOf(C.prototype, { deep: 4 }); put(deep(new C(1))); put(deep(c)); put(deep(c)); put(typeof mid(c)); put(far(c));
Object.setPrototypeOf(C.prototype, B.prototype); put(deep(c)); put(typeof mid(c));`,
  ],
  [
    "a method is read before the first field is written, and the object without a field changes",
    `function make() { return function () { this.initialize.apply(this, arguments); }; }
var kinds = [make(), make(), make()];
for (var k = 0; k < 3; k++) kinds[k].prototype = { r: 0, k: k, initialize: function (r) { if (r) this.r = r; this.s = this.k; } };
function sum(o) { return o.r + o.s; }
var total = 0; for (var i = 0; i < 120; i++) total += sum(new kinds[i % 3](i % 5)); put(total);
function E() {} E.prototype.m = "m"; function m(o) { return o.m; }
var e = new E(); put(m(e)); put(m(e)); e.m = 1; put(m(e)); delete e.m; put(m(e)); put(m(new E()));
var x = new E(); put(m(x)); Object.defineProperty(x, "m", { get: function () { return "got"; } }); put(m(x)); put(m(new E())); put(m(x));
var y = new E(); for (i = 0; i < 12; i++) y["k" + i] = i; put(m(y)); y.m = 2; put(m(y)); put(m(new E())); put(m(y));`,
  ],
  [
    "an array in a variable, while its elements are dense and after, and as a prototype",
    `var list = [1, 2]; list.x = "own";
function size() { return list.length; }
for (var i = 0; i < 4; i++) { put(size()); list.push(i); }
list.pop(); put(size()); list.length = 1; put(size()); list[9] = 1; put(size()); put(size()); put(getX(list));
Object.defineProperty(list, "length", { writable: false }); put(size()); list = []; put(size()); list = "four"; put(size());
function Row(k) { this.k = k; this.j = k; } Row.prototype = [7, 8, 9]; Row.prototype.x = "of the array";
function length(o) { return o.length; }
var row = new Row(1); put(length(row)); put(length(row)); Row.prototype.push(1); put(length(row)); put(getX(row)); put(getX(row));
row.length = 2; put(length(row)); put(Row.prototype.length); put(Object.keys(row).join());`,
  ],
  [
    "a site fails many times, then meets objects it could remember, and changes to them",
    `function mk(p) { function D() { this.d = 1; this.e = 2; } D.prototype = p; return new D(); }
var holder = { far: 1 }, o = mk(mk(mk(mk(mk(holder)))));
function far(o) { return o.far; }
function sum(o, n) { var s = 0; for (var i = 0; i < n; i++) s += far(o); return s; }
put(sum(o, 100)); holder.far = 2; put(sum(o, 100)); A.prototype.far = 3; put(sum(a, 5)); put(sum(o, 5));
var s = 0; for (var i = 0; i < 100; i++) s += o.far; put(s); o = a; for (i = 0; i < 5; i++) s += o.far; put(s);
o.far = 7; for (i = 0; i < 5; i++) s += o.far; put(s); put(sum(a, 5)); delete holder.far; put(typeof far(o)); put(sum(c, 2));`,
  ],
  [
    "top-level code reads many properties of records and of other objects",
    `put(a.x); put(a.y); put(b.x); put(b.z); put(c.w); put(c.x); put(typeof a.z); put(a.deep()); put(b.deep()); put(c.mid());
var plain = { x: 1, deep: null }; put(plain.x); put(plain.deep); put(typeof plain.mid); put("text".length); put([1, 2].length);
A.prototype.deep = null; put(a.deep); put(c.deep); A.prototype.deep = 2; put(a.deep); put(plain.deep); put(c.deep);
put(a.x); a.x = 5; put(a.x); a.fresh = 6; put(a.fresh); put(a.x); delete a.x; put(typeof a.x); put(a.fresh); put(b.x);
for (var i = 0; i < 3; i++) { put(a.y); put(b.y); put(c.name()); put(each[i].deep); }
try { put(a.none.x); } catch (e) { put(e instanceof TypeError); }
Object.defineProperty(B.prototype, "mid", { get: function () { return "got" + this.x; } }); put(b.mid); put(c.mid); put(typeof a.mid);
put(a.none); put(a.none); put(b.none); Object.prototype.none = 1; put(a.none); put(b.none); put(plain.none); delete Object.prototype.none;`,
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
      const added = ["__sloppy_receiver", "__create_compact_record", "__fill_property_site", "__missed_owner_read"];
      expect(watFunctionNames(wat)).toEqual(expect.arrayContaining(added));
      expect(watCallTargets(wat, wat).filter((name) => name === "__bind_this")).toHaveLength(1);
      // Three constructors and the two reachable name methods normalize once each.
      const receivers = watFunctionNames(wat).flatMap((name) =>
        watCallTargets(wat, watFunction(wat, name))
          .filter((target) => target === "__sloppy_receiver")
          .map(() => name),
      );
      expect(receivers).toEqual(expect.arrayContaining(["A", "B", "C"]));
      expect(receivers).toHaveLength(5);
      expect(new Set(receivers).size).toBe(5);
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
          // (#10003) Either the Get itself or the shared read, which tests the kind of the receiver first.
          watCallTargets(wat, watFunction(wat, name)).filter((target) =>
            /(js\.object\.get|__get_with_property_read_base)$/.test(target),
          ),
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

  // (#10675) The conditional construction alone does not identify a constructor.
  const mixed = (known: string) => `
    var out = [], bag = {x: 1, y: 2, z: 3};
    function Wide(v) { ${Array.from({ length: 12 }, (_, i) => `this.f${i} = v;`).join(" ")} }
    function Small(a, b, c) { this.a = a; this.b = b; this.c = c; }
    function make(C) { return new C(4, 5, 6, 7); }
    function read(o) { return o.a; }
    ${known}
    var item = make(bag.x ? Small : Wide);
    out.push(read(item)); item.a = 8; out.push(read(item));
    delete item.a; Small.prototype.a = 9; out.push(read(item));
    out.push(bag.y); out = out.join();`;
  const wide = "out.push(new Wide(3).f3);";
  const rejected = mixed(wide);
  it(
    "reads a changed field and its inherited replacement without record caches",
    async () => {
      await agreesWithNode(ORDINARY_INSTANCES + rejected, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  const POINT = `function P(x, y) { this.x = x; this.y = y; } P.prototype.sum = function () { return this.x + this.y; };`;
  it.each([
    ["only an unknown constructor", mixed(""), true],
    ["only wide resolved constructors beside a dynamic one", rejected, false],
    ["a small resolved constructor as well", mixed(wide + "out.push(read(new Small(7, 8, 9)));"), true],
    ["a constructor of two fields", `${POINT} var p = new P(1, 2); if (p.x !== 1 || p.sum() !== 3) throw 1;`, true],
    ["the same constructor, only called", `${POINT} var o = {}; P.call(o, 1, 2); if (o.x !== 1) throw 1;`, false],
    ["a constructor of one field", `function E(m) { this.m = m; } var e = new E(1); if (e.m !== 1) throw 1;`, false],
  ] as const)(
    "compact records: %s",
    async (_, source, holds) => {
      const result = await compileAfterRpc(ORDINARY_INSTANCES + source, { ...runnerOptions(), emitWat: true });
      const functions = watFunctionNames(result.wat!);
      for (const name of ["__create_compact_record", "__fill_property_site"])
        expect(functions.includes(name)).toBe(holds);
    },
    SLOW,
  );

  it(
    "a module without a site of a module variable leaves out what fills one",
    async () => {
      const source = `${ORDINARY_INSTANCES}
(function () {
function T(x, y, z) { this.x = x; this.y = y; this.z = z; } function get(o) { return o.y; }
if (get(new T(1, 2, 3)) !== 2) throw 1; })();`;
      const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      const functions = watFunctionNames(result.wat!);
      expect(functions).toContain("__fill_property_site");
      for (const name of ["__fill_owner_site", "__missed_owner_read"]) expect(functions).not.toContain(name);
    },
    SLOW,
  );
});
