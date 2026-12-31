// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9685 — the keys that a program names most have a field of their own in every wide record, all others share an array.
// Every row mixes both kinds of keys, by name and by computed keys, and is checked against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

// 128 written names give a strict program receiver layouts, and constructors chosen at run time make wide records.
const names = Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ");
// Of the keys that constructors assign, the 18 with the most accesses get the fields: f0 to f17.
const keys = (letter: string, count: number) => Array.from({ length: count }, (_, i) => letter + i);
const touch = [1, 2, 3, 4]
  .map((k) => `function t${k}(o) { return [${keys("f", 18).map((f) => `o.${f}`)}]; }`)
  .join("\n");
const PROGRAM = `"use strict";
(function (o) { ${names} delete o.wide0; })({});
var out = "", log = 0;
function put(v) { out += (v === null ? "null" : typeof v === "string" ? JSON.stringify(v) : String(v)) + ";"; }
${touch}
function Fixed(v) { this.f0 = v; this.f1 = 1; this.f2 = null; this.f3 = undefined; }
function Mixed(v) { this.r0 = v; this.f3 = "f3"; this.r1 = 2; this.f0 = v; this.f1 = 0; }
function Rare(v) { this.r2 = v; this.r1 = 3; this.r0 = 4; }
function Late(v) { this.f5 = v; }
function Full(v) { ${keys("f", 18)
  .map((k, i) => `this.${k} = ${i % 2 ? i : "v"};`)
  .join(" ")} }
var makers = [Fixed, Mixed, Rare, Late, Full];
function make(i, v) { return new (makers[i])(v); }
var all = "${[...keys("f", 18), ...keys("r", 6)]}".split(",");
function dump(o) { var s = []; for (var k in o) s.push(k + "=" + o[k]); put(s.join()); put(all.map(function (k) { return o[k]; }).join()); put(t1(o).join()); put(Object.keys(o).join()); }
function each(f) { for (var i = 0; i < 10; i++) { var o = make(i % 5, i); put(f(o, i)); dump(o); } }
each(function (o) { return [t2, t3, t4].map(function (t) { return t(o).length; }).join(); });
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "keys are added in every order, by name and computed",
    `each(function (o) { o.f7 = 7; o.r5 = 5; o.f6 = 6; o.r3 = 3; o.f17 = 17; return o.f7 + o.r5 + o.f6 + o.r3 + o.f17; });
each(function (o, i) { all.forEach(function (k, j) { if (j % 3 === i % 3) o[k] = k + i; }); return t2(o).length; });
each(function (o) { all.slice().reverse().forEach(function (k) { o[k] = k; }); return o.r4 + o.f4; });`,
  ],
  [
    "null, undefined and values of every kind",
    `[null, undefined, 0, -0, 1.5, "", "text", true, false, Symbol.iterator, 5n, make(0, 1), [1], put].forEach(function (v) {
  for (var i = 0; i < 4; i++) { var o = make(i, v); o.f0 = v; put(o.f0 === v || v !== v); o.f9 = v; o.r3 = v; put(o.f9 === v && o.r3 === v && o["f9"] === v); put("f9" in o); put(o.hasOwnProperty("f9"));
    o.f0 = 1; put(o.f0); o.f0 = null; put(o.f0); o.f0 = 2; put(o.f0 + 1); put(o.f0 ? 1 : 2); put(o.f9 ? 1 : 2); put(o.f10 ? 1 : 2); put(typeof o.f9); } });`,
  ],
  [
    "keys go, come back, and change their attributes",
    `each(function (o) { delete o.f0; put(o.f0); o.f0 = "back"; delete o.r0; o.f8 = 1; return o.f0; });
each(function (o) { Object.defineProperty(o, "f1", { get: function () { return "got" + ++log; }, set: function (v) { log = v; }, enumerable: true, configurable: true }); o.f1 = 40; return o.f1; });
each(function (o) { Object.defineProperty(o, "f1", { value: 1, writable: false }); try { o.f1 = 2; } catch (e) { put(e.name); } return o.f1; });
[Object.freeze, Object.seal, Object.preventExtensions].forEach(function (f) { each(function (o) { f(o); try { o.f0 = "new"; } catch (e) { put(e.name); } try { o.f10 = 1; } catch (e) { put(e.name); } return o.f0; }); });`,
  ],
  [
    "prototypes have the keys",
    `Fixed.prototype.f9 = "proto"; Late.prototype.f0 = "inherited"; each(function (o) { return [o.f9, o.f0].join(); }); each(function (o) { o.f9 = 1; o.f0 = 2; return [o.f9, o.f0].join(); });
Object.defineProperty(Mixed.prototype, "f8", { get: function () { return "got" + this.f0; }, set: function (v) { log = v; } }); each(function (o) { put(o.f8); o.f8 = 9; put(log); return o.f8; });
var base = make(1, "base"); function Child() { this.f4 = 4; } Child.prototype = base; makers.push(Child);
for (var i = 0; i < 3; i++) { var c = make(5); put(c.f0); put(c.r0); dump(c); c.f0 = i; dump(c); base.f0 = "base" + i; dump(make(5)); } delete base.f0; dump(make(5)); dump(base);`,
  ],
  [
    "objects are copied, listed and compared",
    `each(function (o) { var c = Object.assign({}, o); dump(c); dump(Object.assign(make(3, 1), o)); dump({ ...o, f0: 1 }); put(JSON.stringify(o)); var { f0, ...rest } = o; dump(rest); return Object.entries(o).join() + Object.getOwnPropertyNames(o).length; });
each(function (o) { o.f0 += 1; o.f1++; o.f2 ??= "d"; o.f4 ||= "e"; o.f3 &&= "f"; return o.f0 + "," + o.f1; });
[{ f0: 1 }, [1], "text", 5, function () {}, Object.create(null), new Map()].forEach(function (o) { put(t3(o).join()); try { o.f0 = 3; o.r0 = 4; } catch (e) { put(e.name); } put(o.f0); });
[null, undefined].forEach(function (o) { try { t4(o); } catch (e) { put(e.name); } });`,
  ],
  [
    "rows after a field, more of them than an array has at first",
    `for (var i = 0; i < 40; i++) { var o = make(3, i); all.concat("p1,p2,p3,p4,p5,p6,p7,p8,p9".split(",")).forEach(function (k, j) { if (j > 6 + (i % 5)) o[k] = j; }); o.r0 = i; put(o.p9 + o.r0 + o.r5 + o.f5); if (i % 9 === 0) dump(o); }`,
  ],
  [
    "many keys, and many objects at a time",
    `var many = []; for (var i = 0; i < 300; i++) { var o = make(i % 4, i); if (i % 5 === 0) o.f6 = i; if (i % 7 === 0) o.r4 = i; many.push(o); }
var sum = 0; many.forEach(function (o) { sum += (o.f0 || 0) + (o.f6 || 0) + (o.r4 || 0) + (o.f5 || 0) + (o.r2 || 0); }); put(sum);
var o = make(1, 1); for (var i = 0; i < 80; i++) { o["x" + i] = i; if (i % 20 === 0) { put(o.f0 + o.r1 + o["x" + i]); o.f10 = i; } } put(Object.keys(o).length); dump(make(1, 2));`,
  ],
];

describe("#9685 fields for the keys that a program names most", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "a constructor of such keys only makes no array, and their reads ask the field first",
    async () => {
      const result = await compileAfterRpc(PROGRAM, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const fillers = watFunctionNames(result.wat!).filter((name) => name?.startsWith("__fill_wide_record"));
      const makesArray = (name: string) => watFunction(result.wat!, name).includes("array.new_default");
      // An x stands for a key without a field.
      expect(fillers.filter(makesArray)).toEqual(fillers.filter((name) => name.includes("x")));
      expect(new Set(fillers.map(makesArray))).toEqual(new Set([true, false]));
      const append = watFunction(result.wat!, "__wide_append");
      expect(append).toContain("array.set");
      expect(watCallTargets(result.wat!, append)).toContain("__wide_store");
      expect(result.wat).toContain("__read_fixed_field_17");
      expect(result.wat).not.toContain("__read_fixed_field_18");
    },
    SLOW,
  );
});
