// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8541) An Array.prototype method on a proxy reads, tests, writes and deletes through its traps, in the
// specification's order; the shared object operations also serve the other sites that meet a proxy.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const TRACED = `var out = "", log = [], A = Array.prototype;
function traced(target) {
  return new Proxy(target, {
    get: function (t, k, r) { log.push("g:" + String(k)); return Reflect.get(t, k, r); },
    has: function (t, k) { log.push("h:" + String(k)); return Object.prototype.hasOwnProperty.call(t, k); },
    set: function (t, k, v) { log.push("s:" + String(k)); t[k] = v; return true; },
    deleteProperty: function (t, k) { log.push("d:" + String(k)); return delete t[k]; }
  });
}
function run(name, target, f) {
  log = [];
  var answer;
  try { answer = String(f(traced(target))); } catch (e) { answer = "threw " + e.constructor.name; }
  out += name + "=" + answer + " " + log.join() + " " + Object.keys(target).map(function (k) { return k + "=" + target[k]; }) + "\\n";
}
`;

it.each([
  [
    "the searches and callbacks",
    `run("at", [1, 2, 3], function (p) { return A.at.call(p, -1); });
run("includes", [1, 2, 3], function (p) { return A.includes.call(p, 2); });
run("indexOf", [1, , 3], function (p) { return A.indexOf.call(p, 3); });
run("lastIndexOf", [1, 2, 3], function (p) { return A.lastIndexOf.call(p, 1); });
run("forEach", [1, , 2], function (p) { var s = 0; A.forEach.call(p, function (x) { s += x; }); return s; });
run("every", [1, 2], function (p) { return A.every.call(p, function (x) { return x < 2; }); });
run("some", [1, 2], function (p) { return A.some.call(p, function (x) { return x === 1; }); });
run("find", [1, 2], function (p) { return A.find.call(p, function (x) { return x === 2; }); });
run("reduce", [1, 2, 3], function (p) { return A.reduce.call(p, function (a, b) { return a + b; }); });
run("reduceRight", [1, 2, 3], function (p) { return A.reduceRight.call(p, function (a, b) { return a + "-" + b; }); });`,
  ],
  [
    "the methods that build an array or a text",
    `run("slice", [1, , 3], function (p) { return A.slice.call(p, 0, 3).length; });
run("map", [1, 2], function (p) { return A.map.call(p, function (x) { return x * 2; }); });
run("filter", [1, 2], function (p) { return A.filter.call(p, function (x) { return x > 1; }); });
run("concat", [1, 2], function (p) { return A.concat.call(p, traced([3]), 4); });
run("concat of forwarding proxies", [1], function () { return [].concat(new Proxy([3], {}), new Proxy({ length: 1 }, {})).length; });
run("a proxy as constructor", [1], function () {
  var a = [1, 2];
  a.constructor = new Proxy({}, {});
  return A.slice.call(new Proxy(a, {}), 1);
});
run("isView", [1], function (p) { return [ArrayBuffer.isView(p), ArrayBuffer.isView(new Uint8Array(1))]; });
run("a TypedArray's proxy as constructor", [1], function () {
  var u = new Uint8Array([1, 2]);
  u.constructor = new Proxy({}, {});
  return u.slice(1).length;
});
run("join", [1, 2, 3], function (p) { return A.join.call(p, "-"); });
run("toString", [1, 2], function (p) { return A.toString.call(p); });
run("toLocaleString", [1, 2], function (p) { return A.toLocaleString.call(p); });
run("isArray", [], function (p) { return [Array.isArray(p), Array.isArray(new Proxy(p, {})), Array.isArray(traced({}))]; });`,
  ],
  [
    "the methods that write, and what a refused write or delete throws",
    `run("sort", [3, , 1, 2], function (p) { return A.sort.call(p) === p; });
run("reverse", [3, , 1, 2], function (p) { return A.reverse.call(p) === p; });
run("reverse one", [1], function (p) { return A.reverse.call(p) === p; });
run("shift", [3, , 1, 2], function (p) { return A.shift.call(p); });
run("unshift", [3, , 2], function (p) { return A.unshift.call(p, 7, 8); });
run("pop", [3, 2], function (p) { return A.pop.call(p); });
run("pop empty", { length: 0 }, function (p) { return A.pop.call(p); });
run("push", [3, 2], function (p) { return A.push.call(p, 7, 8); });
run("refused set", [1], function () { return A.push.call(new Proxy([1], { set: function () { return false; } }), 1); });
run("refused delete", [1], function () {
  return A.pop.call(new Proxy([1], { deleteProperty: function () { return false; } }));
});`,
  ],
  [
    "a proxy as the constructor, whose species is read through its traps",
    `function Made() {}
function made(name, constructor) {
  var array = [1, 2];
  array.constructor = constructor;
  run(name, [], function () { return [A.slice.call(array), A.map.call(array, String)].map(function (r) { return r instanceof Made; }); });
}
var holder = {}, none = {};
holder[Symbol.species] = Made;
none[Symbol.species] = null;
made("forwards", new Proxy(holder, {}));
made("trapped", new Proxy(holder, { get: function (t, k) { log.push("ctor:" + String(k)); return t[k]; } }));
made("null", new Proxy(none, {}));
made("not a constructor", new Proxy({}, { get: function () { return 1; } }));`,
  ],
  [
    "a length and indices near 2 ** 53",
    `var far = { 9007199254740989: "a", 9007199254740990: "b", length: 2 ** 53 + 2 };
run("slice", far, function (p) { return A.slice.call(p, -2); });
run("indexOf", far, function (p) { return A.indexOf.call(p, "b", -1); });`,
  ],
])(
  "Array.prototype on a proxy: %s",
  async (_name, source) => {
    await agreesWithNode(TRACED + source, true, runnerOptions());
  },
  600_000,
);

it("stops by name where the species is a proxy", async () => {
  const source = `var array = [1], constructor = {};
constructor[Symbol.species] = new Proxy(function () {}, {});
array.constructor = constructor;
array.slice(0);`;
  await abortsAtRunTime(source, runnerOptions(), "call of a Proxy");
}, 600_000);
