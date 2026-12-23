// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8688 — the built-ins a program names on the global object (`this.decodeURI`) on the Prepared path: the realm stores
// each as the data property §19.1-19.4 describe, and `Object.getOwnPropertyNames` lists every own name.
import { afterEach, expect, it, vi } from "vitest";
import { globalNameReads } from "../src/ir/realm/global-name-reads.js";
import { ts } from "../src/ts-api.js";
import { abortsAtRunTime, agreesWithNode, mainRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

const agrees = (name: string, source: string) =>
  it(name, async () => agreesWithNode(source, true, runnerOptions(), mainRealmOut), SLOW);
const aborts = (name: string, source: string) =>
  it(
    name,
    async () => expect(await abortsAtRunTime(source, runnerOptions(), undefined, mainRealmOut)).toContain("unmodelled"),
    SLOW,
  );

agrees(
  "a function global is a writable, configurable, non-enumerable data property",
  `var g = this, out = "";
function check(obj, name) {
  var d = Object.getOwnPropertyDescriptor(obj, name), v = obj[name], e = false, s = "";
  s += typeof v + (d.value === v) + d.writable + d.enumerable + d.configurable;
  obj[name] = "other"; s += obj[name]; obj[name] = v;
  for (var x in obj) if (x === name) e = true;
  s += e; s += delete obj[name];
  return s + Object.prototype.hasOwnProperty.call(obj, name) + typeof obj[name];
}
out += check(this, "escape") + check(this, "parseInt");
var f = this.decodeURI;
out += [f.name, f.length, Object.getPrototypeOf(f) === Function.prototype, f.hasOwnProperty("prototype")].join();
try { new f(); } catch (e) { out += e instanceof TypeError; }`,
);

agrees(
  "a constructor or namespace read off the global object is the built-in",
  `var g = this;
function G() { return this; }
var A = this.Array, S = g["String"], O = this.Object, I = g.Symbol, it = {}, out;
it[I.iterator] = function () { var i = 0; return { next: function () { return { value: i, done: i++ > 2 }; } }; };
out = [O === Object, A === Array, G().Date === Date, typeof G().Math.sin, typeof this.JSON.parse, g.globalThis === g];
for (var v of it) out.push(v);
A.prototype.join2 = function () { return "patched" + this.length; };
out = out.join() + [1, 2].join2() + S(5) + S.fromCharCode(65);`,
);

agrees(
  "an inherited read, an own setter and a setter of the prototype see the stored property",
  `var g = this, log = "", o = Object.create(this), out;
Object.defineProperty(g, "escape", {
  get: function () { return this === g; }, set: function (v) { log += "s" + v; }, configurable: true });
var x = g.escape; g.escape = 4;
Object.defineProperty(Object.prototype, "isNaN", {
  get: function () { return "proto"; }, set: function (v) { log += "p" + v; }, configurable: true });
var f = g.isNaN; g.isNaN = 1; delete g.isNaN; var inherited = g.isNaN; g.isNaN = 7;
out = [log, x, typeof o.parseInt, "parseInt" in o, o.hasOwnProperty("parseInt"), typeof f, inherited, g.isNaN].join();`,
);

agrees(
  "strict code writes and deletes the property",
  `var g = this, out = "";
(function () {
  "use strict";
  g.parseFloat = 3; out += typeof g.parseFloat + delete g.parseFloat + typeof g.parseFloat;
  try { g.NaN = 1; } catch (e) { out += e.name; }
})();`,
);

agrees(
  "getOwnPropertyNames lists the built-ins, then the declared, then the created names, each once",
  `function f() {} var z = 1; imp = 2; this.expl = 3;
var g = this, P = g.parseInt, seen = {}, dup = "", i;
Object.defineProperty(this, "hid", { value: 1, enumerable: false, configurable: true });
var n = Object.getOwnPropertyNames(this), keep = [];
for (i = 0; i < n.length; i++) {
  if (/^(z|imp|expl|f|hid|n|parseInt|Array|nope)$/.test(n[i])) keep.push(n[i]);
  if (seen["$" + n[i]]) dup += n[i];
  seen["$" + n[i]] = 1;
}
var es5 = ["NaN", "Infinity", "undefined", "eval", "isFinite", "encodeURI", "Object", "Function", "URIError", "Math"];
var missing = es5.filter(function (name) { return n.indexOf(name) < 0; });
delete g.imp; delete g.parseInt;
n = Object.getOwnPropertyNames(g);
var out = [keep.sort().join(), dup, missing.join(), n.indexOf("parseInt"), n.indexOf("imp")].join("|");
g.parseInt = P;
n = Object.getOwnPropertyNames(g);
out += n.indexOf("parseInt") > n.indexOf("z");`,
);

agrees(
  "a program whose only function is a global one tells its type and keeps it across a change of attributes",
  `var g = this, r = "", k; Object.defineProperty(g, "unescape", { enumerable: true });
for (k in g) if (k === "unescape") r += k;
var out = r + typeof g.unescape + Object.getOwnPropertyDescriptor(g, "unescape").writable;`,
);

const PUT = `var g = this, out = ""; function put(o, k, v) { o[k] = v; }\n`;

agrees(
  "a built-in the source reads nowhere bare can be replaced through an alias",
  `${PUT}var P = g.escape; put(g, "escape", function (s) { return "mine" + s; });
out = g.escape("8") + (g.escape === P);`,
);
aborts("a write replaces no built-in the source also reads bare", `${PUT}var A = g.Array; put(g, "Array", 1); Array;`);
aborts("a key the source computes stays unmodelled", `${PUT}var n = ["Arr", "ay"].join(""); put({}, n, g[n]);`);

it("counts the names a source reads on the global object, and the bare ones", () => {
  const reads = (text: string) =>
    globalNameReads(
      [ts.createSourceFile("t.js", text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS)],
      (node) => node.kind === ts.SyntaxKind.ThisKeyword,
      () => true,
      ["Map"],
    );
  expect(reads(`this.escape; this["Array"]; this.Map; this.nope; this.Date = 1;`).namedGlobals).toEqual([
    "Array",
    "escape",
  ]);
  // A string names a function global only, and no name counts where nothing reaches the object.
  expect(reads(`f(this, "escape", "Array");`).namedGlobals).toEqual(["escape"]);
  expect(reads(`f("escape"); g.Array;`).namedGlobals).toEqual([]);
  // A member read of any object counts once the global object escapes.
  expect(reads(`g.Array; this.x;`).namedGlobals).toEqual([]);
  expect(reads(`var g = this; g.Array;`).namedGlobals).toEqual(["Array"]);
  // A read in a method whose name nothing else spells is not worth holding, but its bare names count.
  const host = `var h = { make: function () { h.make; Map; return this.Date + "escape"; }, g: this };`;
  expect(reads(`${host} this.Array; Array;`)).toEqual({ namedGlobals: ["Array"], bareGlobals: ["Array"] });
  expect(reads(`${host} h.make();`).namedGlobals).toEqual(["Date", "escape"]);
  expect(reads(`this.Array; Array; Set;`).bareGlobals).toEqual(["Array"]);
  expect(reads(`this.Array; Array = 1; JSON; function f(JSON) { JSON = 1; }`)).toEqual({
    namedGlobals: [],
    bareGlobals: ["JSON"],
  });
});
