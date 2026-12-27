// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#6972) A function that hands its `arguments` on keeps no memory after the call, and `arguments` has the properties
// that the language gives it, next to arrays with properties of their own.
import { runInNewContext } from "node:vm";
import { setFlagsFromString } from "node:v8";
import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";
import { scriptRowsAgreeWithNode } from "./helpers/script-rows.js";

const CONSTRUCTOR = `
  var Class = { create: function () { return function () { this.initialize.apply(this, arguments); }; } };
  var V = Class.create();
  V.prototype.initialize = function (x, y, z) { this.x = x; this.y = y; this.z = z; };
  V.prototype.add = function (o) { return new V(this.x + o.x, this.y + o.y, this.z + o.z); };
  export function test(n) {
    var acc = new V(0, 0, 0);
    for (var i = 0; i < n; i++) acc = acc.add(new V(1, 2, 3));
    return acc.x + acc.y + acc.z;
  }
`;

const FORWARDER = `
  function sum3(x, y, z) { return x + y + z; }
  function fwd() { return sum3.apply(null, arguments); }
  export function test(n) {
    var s = 0;
    for (var i = 0; i < n; i++) s += fwd(1, 2, 3);
    return s;
  }
`;

function heapGc(): () => number {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  return () => {
    gc();
    gc();
    return process.memoryUsage().heapUsed;
  };
}

describe("#6972: functions that hand their arguments on", () => {
  // Each kept `arguments` object took about 400 bytes: 47 MB here for the constructor, 24 MB for the forwarder.
  it.each([
    ["constructor", CONSTRUCTOR],
    ["forwarder", FORWARDER],
  ])(
    "a %s keeps no memory",
    async (_name, source) => {
      const { test } = await js2Exports(source, { fileName: "probe.js", allowJs: true, skipSemanticDiagnostics: true });
      const heap = heapGc();
      expect(test!(20000)).toBe(120000); // warm up
      const before = heap();
      for (let i = 0; i < 3; i++) expect(test!(20000)).toBe(120000);
      expect((heap() - before) / 1e6).toBeLessThan(6);
    },
    120_000,
  );

  scriptRowsAgreeWithNode([
    [
      "the properties of `arguments`",
      `
var out = [];
function f() {
  var a = arguments;
  out.push(a.length, a.callee === f, typeof a[Symbol.iterator]);
  var d = Object.getOwnPropertyDescriptor(a, "callee");
  out.push(d.writable, d.enumerable, d.configurable);
  a.extra = 42;
  out.push(a.extra, Object.keys(a).join(","));
  Object.defineProperty(a, "named", { value: 7, enumerable: false });
  out.push(a.named, a.hasOwnProperty("named"), "named" in a);
  delete a.callee;
  out.push(a.callee === undefined, a.hasOwnProperty("callee"));
  var it = [];
  for (var x of a) it.push(x);
  out.push(it.join("|"));
  return a;
}
function g() {
  Object.defineProperty(arguments, "0", { value: "zero" });
  return arguments[0] + ":" + arguments.length;
}
function h() { return Array.prototype.slice.call(arguments).join("-"); }
function k(x, y) {
  return (function () { return [].concat.apply([], arguments).length; }).apply(this, arguments);
}
function main() {
  var r = f(1, 2, 3);
  out.push(r.extra, r[1]);
  out.push(g(1, 2), h(4, 5, 6), k(1, 2));
  var r2 = f("a");
  out.push(r === r2, r2.extra, Object.prototype.toString.call(r));
  return out.join(",");
}
return main();`,
    ],
    [
      "an array with properties of its own beside it",
      `
function args() { var a = arguments; a.tag = "t" + a.length; return a; }
function main() {
  var arr = [1, 2, 3];
  Object.defineProperty(arr, "label", { value: "L", enumerable: false });
  var a1 = args(1), a2 = args(1, 2);
  Object.defineProperty(arr, "1", { get: function () { return 20; } });
  return [arr.label, arr[1], a1.tag, a2.tag, a1.callee === args, Object.getOwnPropertyNames(arr).join("")].join(",");
}
return main();`,
    ],
  ]);
});
