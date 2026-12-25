// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9025: instances of classes allocate compact records, and their named sites remember the shape they read. A read of
// a key that no built-in holds is one checked Get, whichever prototypes the program can obtain. Each row warms its
// sites, makes the change they must not miss, and is checked against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

// Two `new` sites of one operand count, so the program's shared construct function meets both classes.
const CLASSES = `"use strict";
var out = "";
function put(v) { out += String(v) + ";"; }
class Point { constructor(x, y) { this.x = x; this.y = y; } sum() { return this.x + this.y; } name() { return "point"; } }
class Box { constructor(w, x) { this.w = w; this.x = x; } sum() { return this.w * this.x; } name() { return "box"; } }
class Bag { items = 0; constructor(x) { this.x = x; } sum() { return this.items + this.x; } }
function getX(o) { return o.x; }
function setX(o, v) { o.x = v; return o.x; }
function sum(o) { return o.sum(); }
function all(o) { put([getX(o), sum(o), typeof o.name].join()); }
var p = new Point(1, 2), b = new Box(3, 4), g = new Bag(5);
for (var i = 0; i < 6; i++) { all(p); all(b); all(g); }
`;

const ROWS: readonly (readonly [string, string])[] = [
  ["one site reads instances of three classes", ``],
  [
    "a method is replaced, deleted and added again",
    `Point.prototype.sum = function () { return "new" + this.x; }; all(p); all(b);
delete Box.prototype.name; all(b); Box.prototype.name = 1; all(b);
p.sum = () => "own"; put(sum(p)); put(sum(new Point(1, 1))); delete p.sum; put(sum(p));`,
  ],
  [
    "fields become accessors, read-only, deleted and frozen",
    `Object.defineProperty(p, "x", { get() { return "got" + this.y; }, set(v) { this.y = v; }, configurable: true });
put(getX(p)); put(setX(p, 9)); put(p.y);
Object.defineProperty(b, "x", { writable: false });
try { setX(b, 1); } catch (e) { put(e.name); } put(b.x);
delete g.x; put(getX(g)); put(setX(g, 2)); put(Object.keys(g).join());
var f = Object.freeze(new Point(1, 2)); try { setX(f, 3); } catch (e) { put(e instanceof TypeError); } put(getX(f));`,
  ],
  [
    "instances grow wider than a record, one key at a time",
    `for (var k = 0; k < 14; k++) { p["k" + k] = k; put(getX(p)); all(p); } put(Object.keys(p).join());
p.extra = null; put(p.extra); put(JSON.stringify(p));`,
  ],
  [
    "a site meets primitives, arrays, functions, null and undefined",
    `var mixed = ["text", 5, true, [1, 2], getX, { x: 1 }, p, Symbol("s")];
for (var r = 0; r < 2; r++) for (var i = 0; i < mixed.length; i++) put(getX(mixed[i]));
for (var n = 0; n < 2; n++) {
  try { getX(n ? null : undefined); } catch (e) { put(e.name + e.message); }
  try { setX(n ? null : undefined, 1); } catch (e) { put(e.name + e.message); }
  try { setX(n ? 1 : "s", 1); } catch (e) { put(e.name); }
}
put(getX(p));`,
  ],
  [
    "a primitive sees what the program adds to its prototype and to the root",
    `String.prototype.x = "on string"; put(getX("text")); put(getX(5));
Object.prototype.x = "on root"; put(getX(5)); put(getX(true)); put(getX({})); put(getX("text")); put(getX(p));
delete String.prototype.x; put(getX("text")); delete Object.prototype.x; put(getX("text")); put(getX(5));`,
  ],
  [
    "a class needs new, may return another object and may keep no field",
    `try { Point(1, 2); } catch (e) { put(e instanceof TypeError); }
class Other { constructor(v) { this.v = v; if (v > 1) return { v: "replaced" }; } }
put(new Other(1).v); put(new Other(2).v);
class None { m() { return "m"; } } var none = new None(); put(none.m()); none.x = 1; put(getX(none)); put(getX(new None()));
class Throws { constructor(v) { this.x = v; if (v) throw this; } }
try { new Throws(7); } catch (e) { put(getX(e)); }`,
  ],
  [
    "a binding is replaced by another constructor",
    `let Kind = Box;
const make = (a, b) => new Kind(a, b);
put(getX(make(1, 2))); Kind = Point; put(getX(make(3, 4)));
Kind = function (a, b) { for (var i = 0; i < 12; i++) this["f" + i] = i; this.x = b; };
put(getX(make(5, 6))); put(Object.keys(make(5, 6)).length);`,
  ],
];

// The program can obtain no built-in prototype, so its realm holds none, whatever a read of a primitive starts on.
const CONVERSIONS = `"use strict";
var out = "";
class Plain { constructor(x) { this.x = x; } }
class Valued { constructor(x) { this.x = x; } valueOf() { return this.x; } }
class Named { constructor(x) { this.x = x; } toString() { return "named" + this.x; } }
function getX(o) { return o.x; }
var values = [new Plain(1), new Valued(2), new Named(3), { x: 4 }, {}, "text", 5, true];
for (var i = 0; i < values.length; i++) {
  var v = values[i], keyed = {};
  keyed[v] = getX(v);
  for (var k in keyed) out += k + "=" + keyed[k] + ";";
  out += v; out += [v + 1, v * 2, v < 3, v == 2, \`\${v}\`, getX(v)] + ";";
}
try { out += { x: 1, toString: 1, valueOf: 1 }; } catch (e) { out += e instanceof TypeError; }
try { out += { x: 1, toString: 1 }; } catch (e) { out += e instanceof TypeError; }`;

const compileWat = async (source: string): Promise<string> => {
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  return result.wat!;
};

describe("#9025 instances of classes", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => {
      await agreesWithNode(CLASSES + source, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it(
    "objects and instances become strings, numbers and keys in a program that reads names off primitives",
    () => agreesWithNode(CONVERSIONS, true, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "a program of classes without an object literal or a prototype in reach has records and site caches",
    async () => {
      // (#9150) The facts turn these classes into structs. They say nothing of a program that spells `caller`.
      const wat = await compileWat(`${CLASSES} put("caller");`);
      expect(watFunctionNames(wat)).toEqual(
        expect.arrayContaining(["__create_compact_record", "__fill_property_site", "__fill_owner_site"]),
      );
      // The construct function that both sites with two operands share allocates records: each class passed is small.
      expect(watCallTargets(wat, watFunction(wat, "__construct:2"))).toContain("__create_compact_record");
    },
    SLOW,
  );

  it(
    "a shared construct function that mostly gets wide classes allocates ordinary objects",
    async () => {
      const fields = Array.from({ length: 12 }, (_, i) => `this.f${i} = v;`).join(" ");
      const wide = ["A", "B", "C"].map(
        (name) => `class ${name} { constructor(v) { ${fields} } } put(new ${name}(1).f3);`,
      );
      const wat = await compileWat(`"use strict"; var out = ""; function put(v) { out += v; }
${wide.join("\n")} class S { constructor(v) { this.v = v; } } put(new S(1).v);`);
      expect(watFunctionNames(wat)).not.toContain("__create_compact_record");
    },
    SLOW,
  );
});
