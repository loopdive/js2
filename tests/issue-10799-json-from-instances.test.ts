// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10799: instances of classes are written as JSON as Node writes them, and stay what they were. */
import { describe, expect, it } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileDeferredModule, freshRealmOut } from "./helpers/prepared-node-agreement.js";

const PUT = `
  var out = "";
  function put(f) { var t; try { t = JSON.stringify(f()); } catch (e) { t = e.name; } out += t + ";"; }
`;
const INSTANCES = `${PUT}
  class Point { constructor(x, y) { this.x = x; this.y = y; } norm() { return this.x + this.y; } get z() { return 9; } }
  class Named extends Point { constructor(x, name) { super(x, null); this.name = name; } }
  class Odd { constructor(v) { this['a"b'] = v; this["\\n"] = v; this[""] = v; this["漢"] = v; } }
  class Long { constructor() { this.${"k".repeat(70)} = 1; this.b = 2; } }
  class Empty {}
  class Many { constructor() { for (var i = 0; i < 12; i++) this["n" + i] = i; } }
  class Nine { constructor() { ${"abcdefghi".replace(/./g, (c) => `this.${c} = "${c}"; `)} } }
  class Own { constructor() { this.a = 1; this.toJSON = function () { return "own"; }; } }
  class Plain { constructor() { this.a = 1; this.toJSON = 2; } }
  class Holes { constructor() { this.a = undefined; this.b = 1; this.c = function () {}; this.d = NaN; this.e = -0; } }
  function Old(a) { this.a = a; } Old.prototype.b = 2;
  // Each twice: the first time makes the names of the members, the second one uses them.
  function all() {
    put(function () { return [new Point(1, 2), new Named(0.5, "n"), { p: new Point(new Point(1), [new Named()]) }]; });
    put(function () { return [new Odd(1), new Empty(), new Nine(), new Many(), new Old(new Empty()), new Holes()]; });
    put(function () { return [new Long(), new Point(1)]; });
    put(function () { return [new Point(1), new Own()]; });
    put(function () { return new Plain(); });
    put(function () { var p = new Point(1, 2); p.y = p; return p; });
    put(function () { var p = new Point(1, 2); p["2"] = 3; p["1"] = 4; return p; });
    put(function () { var p = new Point(1, 2); delete p.x; p.x = 3; return p; });
    put(function () { var p = new Point(1, 2); Object.defineProperty(p, "x", { enumerable: false }); return p; });
    put(function () { var p = new Point(1, 2); Object.defineProperty(p, "x", { get() { return 7; } }); return p; });
    put(function () { return [Object.freeze(new Point(1, 2)), Object.seal(new Point(3, 4))]; });
  }
  all(); all();
  // A prototype that gets a toJSON and loses it again.
  Point.prototype.toJSON = function (k) { return k + this.x; };
  all();
  delete Point.prototype.toJSON;
  all();
  Object.defineProperty(Point.prototype, "toJSON", { get() { return () => "got"; }, configurable: true });
  put(function () { return [new Empty(), new Named(1, "n")]; });
  delete Point.prototype.toJSON;
  Object.prototype.toJSON = function () { return "all"; };
  put(function () { return new Point(1, 2); });
  delete Object.prototype.toJSON;
  // Written instances are read, changed and listed as before.
  var p = new Named(1, "n"), first = JSON.stringify(p);
  p.x++; p.name += "m"; p.more = [p.x];
  out += first + JSON.stringify(p) + Object.keys(p) + p.norm() + p.z + (p instanceof Point);
  out += JSON.stringify(p, null, 1) + JSON.stringify(p, ["x"]) + JSON.stringify(p, (k, v) => (k === "x" ? 0 : v));
`;

const PROTOTYPES = `${PUT}
  class Point { constructor(x) { this.x = x; } }
  function on(prototype) { var o = new Point(1); Object.setPrototypeOf(o, prototype); return o; }
  function all() {
    put(function () { return [on(null), on({}), on(Object.create(null)), on({ y: 1 }), on(on(null))]; });
    put(function () { return [new Point(2), on({ toJSON() { return "near"; } })]; });
    put(function () { return [on(Object.create({ toJSON() { return "far"; } })), on({ toJSON: 1 })]; });
    for (const prototype of [[], function () {}, new Date(0), Date.prototype, new Map(), Object("text"), Object(1)])
      put(function () { return [on(prototype)]; });
    put(function () { return [on(Array.prototype), on(Error.prototype), on(Map.prototype)]; });
    put(function () {
      var asked = [];
      var o = on(new Proxy({}, { get(t, k) { asked.push(k); return k === "toJSON" ? () => "proxy" : t[k]; } }));
      var text = JSON.stringify([o]);
      return [text, asked];
    });
  }
  all(); all();
  class List extends Array {} class Keyed extends Map {} class Failure extends Error {} class Day extends Date {}
  class Count extends Number {} class Word extends String {} class Bytes extends Uint8Array {}
  put(function () { return [List.of(1, 2), new Keyed([[1, 2]]), new Failure("no"), new Day(0), new Count(3)]; });
  put(function () { return [new Word("w"), new Bytes(2), /x/g, new Error("e"), new Set([1]), Symbol, Math, JSON]; });
  put(function () { return (function () { return arguments; })(1, "b"); });
  put(function () { var w = new WeakMap(); w.a = 1; var e = new Failure("x"); e.code = 3; return [w, e]; });
  put(function () { return [Object(1n)]; });
  put(function () { return [globalThis.undefined, Promise.resolve(1), function* () {}()]; });
`;

// The object with 128 names is what makes the instances records of the other kind.
const wide = Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ");
const WIDE = `(function (o) { ${wide} delete o.wide0; })({});`;

describe.each(["wasmgc", "linear"] as const)("instances as JSON on %s", (backend) => {
  const target = backend === "linear" ? "linear" : "standalone";
  it.each([
    ["in compact records", INSTANCES, "__compact_json"],
    ["in wide records", WIDE + INSTANCES, "__wide_json"],
    ["with other prototypes", PROTOTYPES, "plain-prototype"],
  ])(
    "writes them as Node does %s",
    async (_name, source, writer) => {
      const exported = `${source}
export function size(): number { return out.length; }
export function unit(i: number) { return out.charCodeAt(i); }`;
      const compiled = await compileDeferredModule(exported, { target, backend, emitWat: true });
      expect(compiled.wat).toContain(writer);
      const { __module_init, size, unit } = instantiatePreparedArtifact(compiled).instance.exports as Record<
        string,
        (i?: number) => number
      >;
      __module_init!();
      const out = Array.from({ length: size!() }, (_, i) => String.fromCharCode(unit!(i))).join("");
      expect(out.split(";")).toEqual(freshRealmOut(source).split(";"));
    },
    120_000,
  );
});
