// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9471 — a function's own object (`length`, `name`, `prototype`) is made when something first reads it. Every row
// reaches a fresh function by another way, and is checked against node.
import { describe, expect, it } from "vitest";
import {
  agreesWithNode,
  compileDeferredModule,
  freshRealmOut,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;
const PROGRAM = `var out = "";
function put(v) { out += String(v) + ";"; }
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
function held(f) { return f; }
function fresh(i) { return function named(a, b) { return i + (a || 0); }; }
function own(f) { return Object.getOwnPropertyNames(f).filter(function (k) { return k !== "arguments" && k !== "caller"; }).join(); }
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "its own properties are read first",
    `var f = fresh(1); put(f.name); put(fresh(2).length); put(typeof fresh(3).prototype); put(own(fresh(4)));`,
  ],
  [
    "a key is read by its value, tested and looked up",
    `var k = held("len") + "gth"; put(fresh(1)[k]); put(k in fresh(2)); put(fresh(3).hasOwnProperty(k)); put("nothing" in fresh(4));
put(Object.keys(fresh(5)).length); put(JSON.stringify(Object.getOwnPropertyDescriptor(fresh(6), "name")));`,
  ],
  [
    "its prototype is one object that names it",
    `var f = fresh(1); put(f.prototype === f.prototype); put(f.prototype.constructor === f); put(fresh(1).prototype === f.prototype);
put(Object.getPrototypeOf(f.prototype) === Object.prototype); put(JSON.stringify(Object.getOwnPropertyDescriptor(f, "prototype")));`,
  ],
  [
    "the first use writes, defines or deletes",
    `var f = fresh(1); f.extra = 5; put(own(f)); put(f.extra + f.length);
var g = fresh(2); g.prototype = { tag: 7 }; put(new g().tag); var h = fresh(3); put(delete h.name); put(own(h)); put(h.name === "");
var d = fresh(4); Object.defineProperty(d, "name", { value: "other" }); put(d.name); put(own(d)); put(attempt(function () { "use strict"; fresh(5).length = 1; }));`,
  ],
  [
    "it is frozen, closed or gets another prototype",
    `var f = Object.freeze(fresh(1)); put(Object.isFrozen(f)); f.extra = 1; put(f.extra);
var g = fresh(2); Object.preventExtensions(g); g.extra = 1; put(g.extra); put(Object.isExtensible(fresh(3)));
var h = fresh(4); Object.setPrototypeOf(h, { inherited: 8 }); put(h.inherited); put(h.name); put(own(h));`,
  ],
  [
    "it constructs",
    `var F = held(function (v) { this.v = v; }); var o = new F(3); put(o.v); put(o instanceof F); put(o.constructor === F);
F.prototype.twice = function () { return this.v * 2; }; put(o.twice()); put(Reflect.construct(fresh(1), [2]) instanceof Object);
put(attempt(function () { return new (held(() => 1))(); })); put(Object.create(F.prototype) instanceof F);`,
  ],
  [
    "arrows, methods, accessors, classes and generators",
    `var a = (x) => x, o = { m(p) { return p; }, get g() { return 1; } }; put(own(a)); put(a.hasOwnProperty("prototype")); put(own(o.m)); put(o.m.name);
put(Object.getOwnPropertyDescriptor(o, "g").get.name);
class A { constructor(v) { this.v = v; } get() { return this.v; } static make(v) { return new this(v); } }
class B extends A { static extra = 4; get() { return super.get() + 1; } }
put(B.make(5).get()); put(B.name + B.length + B.extra); put(own(A)); put(Object.getPrototypeOf(B) === A); put(attempt(function () { return A(); }));
function* gen(n) { for (var i = 0; i < n; i++) yield i; } put([...gen(3)].join()); put(own(gen)); put(gen.prototype.hasOwnProperty("constructor"));
put(Object.getPrototypeOf(gen(1)) === gen.prototype); put(attempt(function () { return new gen(1); }));`,
  ],
  [
    "it is called through call, apply and bind",
    `put(fresh(1).call(null, 2)); put(fresh(1).apply(null, [3])); var b = fresh(5).bind(null, 6); put(b()); put(b.name); put(b.length); put(own(b));
put([3, 1, 2].sort(function (x, y) { return x - y; }).map(fresh(1)).join()); put(fresh(1)(1));`,
  ],
  [
    "its text, its string and its place as a key",
    `put(typeof fresh(1).toString()); put(String(function abc(x) { return x; })); var m = new Map(), f = fresh(1); m.set(f, 1); put(m.get(f)); put(m.has(fresh(1)));
put(Object.prototype.toString.call(fresh(1))); put(typeof fresh(1)); put(fresh(1) == fresh(1)); put(JSON.stringify({ f: fresh(1), n: 1 }));`,
  ],
  [
    "a function that stands ready at the start is used later, again and again",
    `function top(a) { return a; } var table = { one: top, two: fresh(2) };
for (var i = 0; i < 3; i++) { put(table.one.name + table.two.length); table.two.count = (table.two.count || 0) + 1; } put(table.two.count); put(top.prototype.constructor === top);`,
  ],
];

describe("#9471 pending function objects", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "an initializer makes no object, and the one reader of the field does",
    async () => {
      const { wat, errors } = await compileAfterRpc(`${PROGRAM}put(fresh(1)(1));`, {
        ...runnerOptions(),
        emitWat: true,
      });
      expect(errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const making = watFunctionNames(wat!).filter((name) => name.endsWith(":make"));
      expect(making.length).toBeGreaterThan(0);
      for (const name of making)
        expect(watCallTargets(wat!, watFunction(wat!, name.slice(0, -":make".length)))).toEqual([]);
      expect(watCallTargets(wat!, watFunction(wat!, "__function_object"))).toEqual(making);
    },
    SLOW,
  );

  it(
    "a stack overflow while an object is made leaves none half made",
    async () => {
      const { binary } = await compileDeferredModule(`
const functions: any[] = []; for (let i = 0; i < 400; i++) functions.push(function u(a: any) { return a; });
let next = 0, start = 0;
function dive(depth: number): number { if (depth >= start) functions[next++].prototype; return dive(depth + 1) + 1; }
export function overflow(from: number): number { start = from; return dive(0); }
export function broken(): number {
  let count = 0;
  for (let i = 0; i <= next && i < 400; i++) {
    const f = functions[i];
    if (!(f.name === "u" && f.length === 1 && f.prototype && f.prototype.constructor === f)) count++;
  }
  return count;
}`);
      const module = new WebAssembly.Module(binary);
      let runs = 0;
      for (let from = 500; from < 200_000; from = Math.ceil(from * 1.002)) {
        const exports = new WebAssembly.Instance(module).exports as Record<string, (from?: number) => number>;
        exports.__module_init!();
        try {
          exports.overflow!(from);
        } catch {
          // The overflow, or no function left to read.
        }
        expect(exports.broken!()).toBe(0);
        runs++;
      }
      expect(runs).toBeGreaterThan(100);
    },
    SLOW,
  );
});
