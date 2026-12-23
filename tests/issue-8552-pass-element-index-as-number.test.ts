// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8552 — the element at an integer index is read, written, defined, deleted and looked up by its number, not by the
// number's text. Both backends print what node prints: for keys around every limit (2^32 - 1 is no array index, 2^53
// no exact integer), on each kind of object, in source accesses and in the algorithms of Array.prototype.
import { afterEach, expect, it, vi } from "vitest";
import { integerIndexOf } from "../src/ir/program/dynamic-index-operations.js";
import { BACKENDS } from "./helpers/neutral-programs.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;
const agrees = (name: string, program: string) => it(name, async () => printsAsNode(program, BACKENDS), SLOW);

it("only the exact text of an integer up to 2^53 - 1 is an index", () => {
  expect(["0", "15", "4294967296", "9007199254740991"].map(integerIndexOf)).toEqual([
    0, 15, 4294967296, 9007199254740991,
  ]);
  for (const text of ["", "-0", "01", "1.0", "1.5", "-1", " 1", "1e3", "9007199254740992", "NaN", "Infinity"])
    expect(integerIndexOf(text), text).toBeUndefined();
});

/** A value as text that tells -0 from 0 and a string from a number. */
const SHOW = `function show(value) {
  if (value === undefined) return "undefined";
  if (typeof value === "number") return value === 0 && 1 / value < 0 ? "-0" : String(value);
  return typeof value + " " + String(value);
}
`;

agrees(
  "a computed key: read, `in`, write, compound assignment, increment and delete on each kind of object",
  `${SHOW}function attempt(run) {
  try { return show(run()); } catch (error) { return error instanceof TypeError ? "TypeError" : "thrown " + String(error); }
}
var numbers = [0, 15, 16, 2147483648, 4294967294, 4294967295, 4294967296, 9007199254740991, 9007199254740992, 576460752303423488, -0, 1.5, -1, NaN, Infinity];
var texts = ["0", "15", "16", "4294967295", "9007199254740991", "01", "1.0", "-0"];
var trace = "";
var kinds = {
  array: function () { return [5, 6]; },
  like: function () { return { 0: "zero", length: 3 }; },
  function: function () { return function () {}; },
  string: function () { return new String("ab"); },
  arguments: function () { return (function () { return arguments; })(7, 8); },
  typed: function () { return new Float64Array([1, 2]); },
  accessor: function () {
    var proto = {}, object = Object.create(proto);
    numbers.concat(texts).forEach(function (key, position) {
      var target = position % 2 ? proto : object;
      Object.defineProperty(target, key, {
        configurable: true,
        get: function () { trace += "g" + (this === object) + String(key); return key; },
        set: function (value) { trace += "s" + (this === object) + String(value); },
      });
    });
    return object;
  },
  inherited: function () { return Object.create([1, , 3]); },
  frozen: function () { return Object.freeze([1, 2]); },
};
function present(o, key) {
  // The answer of \`in\` for a missing key that is no index needs properties the realm does not have: a run-time abort.
  if (typeof key === "number" && key >= 0 && key < 9007199254740992 && key % 1 === 0) return String(key in o);
  return "-";
}
function check(kind, key) {
  // The text of a number with more than 15 digits is a run-time abort on a TypedArray.
  if (kind === "typed" && Number(key) > 1e15 && Number(key) !== Infinity) return;
  var o = kinds[kind](), t = "";
  trace = "";
  t += attempt(function () { return o[key]; });
  t += "|" + attempt(function () { return present(o, key); });
  t += "|" + attempt(function () { return (o[key] = "w"); });
  t += "|" + attempt(function () { return o[key]; });
  t += "|" + attempt(function () { return (o[key] += 1); });
  t += "|" + attempt(function () { return o[key]++; });
  t += "|" + attempt(function () { return o[key]; });
  t += "|" + attempt(function () { return delete o[key]; });
  t += "|" + attempt(function () { return present(o, key); });
  t += "|" + attempt(function () { return o[key]; });
  print(kind + "[" + show(key) + "]: " + t + "|" + (kind === "typed" || kind === "string" ? "" : Object.keys(o).join()) + "|" + show(o.length) + "|" + trace);
}
for (var kind in kinds) {
  for (var i = 0; i < numbers.length; i++) check(kind, numbers[i]);
  for (var j = 0; j < texts.length; j++) check(kind, texts[j]);
}`,
);

/** Prints a line per run: its answer and what its accessors traced. */
const LOG = `var trace = "";
function log(name, run) {
  var text;
  trace = "";
  try { text = String(run()); } catch (error) { text = error instanceof TypeError ? "TypeError" : "thrown " + String(error); }
  print(name + ": " + text + trace);
}
`;

const ACCESS = `function list(o) { return Object.keys(o).map(function (k) { return k + "=" + String(o[k]); }).join(); }
function same(v) { return v; }
function read(o, k) { return o[k]; }
function first(o) { return o[0]; }
function third(o) { return o[2]; }
function write(o, k, v) { "use strict"; o[k] = v; return o[k]; }
function converted(name, v) { var o = {}; o.valueOf = function () { trace += " " + name; return v; }; return o; }
`;

agrees(
  "constant keys on arrays, objects, strings, primitives, sloppy arguments and TypedArrays",
  `${LOG}${ACCESS}log("array", function () { var a = [1, 2]; a[0] = "x"; a["1"] += "y"; a[4294967295] = "far"; a[4294967294] = "last"; a["01"] = "text"; a[-0] += "z"; return [a[0], a["0"], a["01"], a[4294967295], a.length, list(a), 1 in a, 2 in a, "1" in a, 4294967294 in a, delete a[1], 1 in a, a[1]].join(); });
log("object", function () { var o = {}; o[2] = 1; o["1"] = 2; o[1.5] = 3; o[-1] = 4; o["1.0"] = 5; o[9007199254740991] = 6; o[9007199254740992] = 7; o[2]++; o["1"] *= 4; --o[1.5]; return [list(o), o["2"], o[1], o["1.5"], 2 in o, 3 in o, delete o[2], delete o["1"], list(o)].join(); });
log("string object", function () { var s = new String("abc"); s[5] = "five"; return [s[0], s["1"], s[3], s[5], 1 in s, 3 in s, 5 in s, "2" in s, delete s[5], s[5]].join(); });
log("string object write", function () { "use strict"; var s = new String("abc"); s[0] = "x"; return s[0]; });
log("string object delete", function () { "use strict"; var s = new String("abc"); return delete s[0]; });
log("primitives", function () { Object.prototype[7] = "seven"; var r = [first("abc"), third("abc"), third("ab"), first(5), first(true), read("abc", 1), read("abc", 3), read("abc", 7)].join(); delete Object.prototype[7]; return r; });
log("arguments", function () { function f(a, b) { arguments[0] = "w"; b = "v"; arguments[2] = "u"; return [a, arguments[1], arguments[2], arguments[3], 0 in arguments, 3 in arguments, arguments.length, delete arguments[0], arguments[0], a].join(); } return f(1, 2); });
log("typed", function () { var t = same(new Uint8Array(3)); t[0] = 257; t[1] = "5"; t[2] = converted("value", 9); t[3] = converted("past", 9); t["1"] += 1; t["-0"] = 4; t["1.0"] = 6; var i = 1; t[i] = "8"; t[i] += "1"; t[4294967296] = "4"; write(t, 0, converted("computed", 7)); write(t, 4294967296, converted("far", 7)); write(t, -1, converted("negative", 7)); write(t, 1.5, converted("half", 7)); i = 9007199254740991; t[i] = "5"; return [t[0], t[1], t[2], t[3], 1 in t, 3 in t, t["1.0"]].join(); });`,
);

agrees(
  "strict and sloppy failures, inherited accessors",
  `${LOG}${ACCESS}log("typed frozen index", function () { "use strict"; var t = new Uint8Array(1); return delete t[0]; });
log("typed absent delete", function () { "use strict"; var t = new Uint8Array(1); return delete t[5]; });
log("frozen", function () { "use strict"; var a = Object.freeze([1]); a[0] = 2; return a; });
log("frozen delete", function () { "use strict"; var a = Object.freeze([1]), i = 0; return delete a[i]; });
log("frozen sloppy", function () { var a = Object.freeze([1]), i = 0; a[i] = 2; a[1] = 3; return [a.join(), delete a[i]].join(); });
log("apply", function () { var list = Object.create({ get 1() { trace += "g"; return "one"; } }); list.length = 3; list[0] = "zero"; function join(x, y, z) { return [x, y, z, arguments.length].join("|"); } return join.apply(null, list) + join.apply(null, [1, , 3]) + Reflect.apply(join, null, list); });
log("fixed length", function () { "use strict"; var a = [1]; Object.defineProperty(a, "length", { writable: false }); var i = 1; a[i] = 2; return a; });
log("getter only", function () { "use strict"; var o = { get 0() { return "g"; } }, i = 0; o[i] = 1; return o; });
log("inherited setter", function () { var p = { set 3(v) { trace += " set" + v + (this === o); }, get 3() { return "got"; } }, o = Object.create(p), i = 3; o[3] = "a"; o[i] = "b"; o[i] += "c"; return [o[3], list(o), 3 in o, i in o].join(); });
log("call", function () { var a = [function (x) { return this === a && x; }], i = 0; return [a[0](5), a[i](6), a["0"](7)].join(); });`,
);

agrees(
  "evaluation order, keys that are objects, null bases, Reflect, 'in', errors and 'for in'",
  `${LOG}${ACCESS}log("order", function () { function step(n, v) { trace += " " + n; return v; } var a = [1, 2]; step("o", a)[step("k", 1)] = step("v", 9); step("o", a)[step("k", 0)] += step("v", 9); return a.join(); });
log("undefined base read", function () { var u, i = 0; return u[i]; });
log("undefined base constant", function () { var u; return u[0]; });
log("null base write", function () { var u = null, i = 0; u[i] = 1; });
log("null base delete", function () { var u = null; return delete u[0]; });
log("key object", function () { var a = [1, 2], k = { toString: function () { trace += " key"; return "1"; } }; a[k] = a[k] + 5; return [a[k], a[true], a[null], a[undefined]].join(); });
log("logical", function () { var a = [0, null, 3], i = 1, r = []; r.push(a[0] || (a[0] = 5)); r.push(a[2] && (a[2] = 7)); return a.join() + r.join(); });
log("Reflect", function () { var o = { get 1() { return this.x; }, x: "own" }, a = [4, 5]; return [Reflect.get(o, 1, { x: "other" }), Reflect.get(a, 1), Reflect.has(a, 1), Reflect.has(a, 2), Reflect.set(a, 2, 6), Reflect.deleteProperty(a, 0), list(a)].join(); });
log("missing argument", function () { function f() { return arguments[2]; } var r = f(1); return r; });
log("in", function () { var a = [1, , 3], i = 1; return [0 in a, i in a, i + 1 in a, 5 in a, 0 in {}, 0 in function () {}, 0 in new Number(1)].join(); });
log("error", function () { var e = new Error("m"), i = 0; e[i] = 1; return [e[0], e[1], 0 in e, 1 in e].join(); });
log("for in", function () { var a = [1, 2, 3], seen = ""; for (var k in a) { seen += k + a[k]; delete a[2]; } return seen; });`,
);

agrees(
  "the array methods of a program with a proxy, on an array and on the proxy",
  `var trace = [];
var handler = {
  get: function (t, k, r) { trace.push("get " + typeof k + " " + String(k)); return Reflect.get(t, k, r); },
  has: function (t, k) { trace.push("has " + typeof k + " " + String(k)); return Reflect.has(t, k); },
  set: function (t, k, v) { trace.push("set " + typeof k + " " + String(k)); t[k] = v; return true; },
  deleteProperty: function (t, k) { trace.push("delete " + typeof k + " " + String(k)); return delete t[k]; },
};
function run(name, list) {
  trace = [];
  var answers = [list.indexOf(3), list.lastIndexOf(1), list.includes(undefined), list.join("-")];
  answers.push(list.reduce(function (a, b) { return a + b; }), list.pop(), list.shift(), list.reverse().join());
  answers.push(list.length, 1 in list, 5 in list);
  print(name + " " + answers.join("|") + " " + trace.join());
}
run("array", [1, 2, 3, , 5]);
run("proxy", new Proxy([1, 2, 3, , 5], handler));`,
);

agrees(
  "a proxy's traps get the text of the index",
  `${LOG}var handler = {
  get: function (t, k, r) { trace += " get " + typeof k + k; return k === "length" ? t.length : k === "0" ? t[0] : k === "1" ? t[1] : k === "2" ? t[2] : k; },
  set: function (t, k, v, r) { trace += " set " + typeof k + k; return true; },
  has: function (t, k) { trace += " has " + typeof k + k; return k === "0" || k === "1"; },
  deleteProperty: function (t, k) { trace += " delete " + typeof k + k; return Reflect.deleteProperty(t, k); },
};
[0, 1, 5, 4294967295, 4294967296, 9007199254740991, -0].forEach(function (i) {
  log("proxy " + i, function () { var p = new Proxy([1, 2], handler); return [p[i], i in p, (p[i] = 7), (p[i] += 1), p[i], delete p[i], p[i]].join(); });
});
log("proxy constant", function () { var p = new Proxy({ 1: "one" }, handler); return [p[1], 1 in p, (p["2"] = 7), p[2]++, delete p[1], 1 in p].join(); });`,
);

const KEYS = `function keys(value) { return Object.keys(value).join(); }
`;
const HOLES = `function holes() { var a = [3, , 1, , 2]; a.name = "h"; return a; }
function all(a) { var t = ""; for (var i = 0; i < a.length; i++) t += (Object.prototype.hasOwnProperty.call(a, i) ? show(a[i]) : "hole") + ";"; return t + a.length + keys(a); }
`;

agrees(
  "the algorithms of Array.prototype at indexes up to 2^53 - 1",
  `${LOG}${SHOW}${KEYS}// An array-like at the largest indexes, with accessors on itself and on its prototype.
function like() {
  var proto = { get 9007199254740989() { trace += "g"; return this.tag; }, set 9007199254740988(v) { trace += "s" + v; } };
  var object = Object.create(proto);
  object.tag = "proto";
  object.length = 9007199254740991;
  object["9007199254740990"] = "last";
  object["4294967296"] = "two32";
  return object;
}
log("lastIndexOf last", function () { return Array.prototype.lastIndexOf.call(like(), "last"); });
log("lastIndexOf getter", function () { return Array.prototype.lastIndexOf.call(like(), "proto"); });
log("indexOf from 2^32", function () { return Array.prototype.indexOf.call(like(), "two32", 4294967295); });
log("includes hole", function () { return Array.prototype.includes.call(like(), undefined, 9007199254740980); });
log("pop", function () { var o = like(); var v = Array.prototype.pop.call(o); return v + o.length + keys(o); });
log("push at the end", function () { var o = like(); o.length = 9007199254740988; return Array.prototype.push.call(o, "a", "b"); });
log("push past the end", function () { return Array.prototype.push.call(like(), 1); });
log("slice", function () { var o = like(); return Array.prototype.slice.call(o, 9007199254740988).join("|"); });
log("concat of a large start", function () { var o = like(); o[Symbol.isConcatSpreadable] = true; return [1].concat(o); });`,
);

agrees(
  "reads, writes and deletes of the algorithms over holes",
  `${LOG}${SHOW}${KEYS}${HOLES}log("reverse", function () { return all(holes().reverse()); });
log("sort", function () { return all(holes().sort()); });
log("sort by", function () { return all(holes().sort(function (x, y) { return y - x; })); });
log("map", function () { return all(holes().map(function (v, i, o) { return v * 10 + i + o.length; })); });
log("filter", function () { return all(holes().filter(function (v) { return v !== 1; })); });
log("forEach", function () { var t = ""; holes().forEach(function (v, i) { t += i + "=" + v + ";"; }); return t; });
log("every", function () { return holes().every(function (v) { return v > 0; }); });
log("some", function () { return holes().some(function (v, i) { return i === 1; }); });
log("find", function () { return holes().find(function (v, i) { return i === 1; }); });
log("findIndex", function () { return holes().findIndex(function (v) { return v === undefined; }); });`,
);

agrees(
  "reductions, copies and results of the algorithms over holes",
  `${LOG}${SHOW}${KEYS}${HOLES}log("reduce", function () { return holes().reduce(function (s, v, i) { return s + "," + v + "@" + i; }); });
log("reduceRight", function () { return holes().reduceRight(function (s, v, i) { return s + "," + v + "@" + i; }); });
log("join", function () { return holes().join("-"); });
log("toString", function () { return String(holes()); });
log("slice of holes", function () { return all(holes().slice(1, 4)); });
log("concat", function () { return all(holes().concat([7, , 8], 9)); });
log("pop push", function () { var a = holes(); a.pop(); a.pop(); a.push(4, 5); return all(a); });
log("from", function () { return all(Array.from({ length: 3, 0: "a", 2: "c" }, function (v, i) { return v + i; })); });
log("from iterated", function () { return all(Array.from(holes())); });
log("of", function () { return all(Array.of(1, undefined, 3)); });
log("Array()", function () { return all(new Array(1, 2, 3)) + all(new Array(2)); });
log("spread rest", function () { var a, r; [a, ...r] = [1, 2, 3]; return a + all(r); });`,
);

agrees(
  "an index accessor of Array.prototype is read through a hole, and no define calls it",
  `${LOG}${SHOW}${KEYS}${HOLES}// An index accessor of Array.prototype is read through a hole, and no literal or result define calls it.
Object.defineProperty(Array.prototype, "1", { configurable: true, get: function () { trace += "G"; return 100 + this.length; }, set: function (v) { trace += "S" + v; } });
log("prototype getter", function () { return all(holes()) + holes().join("-"); });
log("prototype getter reverse", function () { return all(holes().reverse()); });
log("prototype getter sort", function () { return all(holes().sort()); });
log("prototype setter untouched", function () { return all([5, 6].concat([7, 8]).map(function (v) { return v; }).filter(function () { return true; })) + all(Array.of(1, 2)); });
log("prototype setter by push", function () { var a = [0]; a.push(9); return a.length + keys(a); });
log("typed array from an iterable", function () { return new Float64Array(new Set([4, 5])).join(); });
log("rest untouched", function () { var a, r; [a, ...r] = [1, 2, 3]; return all(r); });
delete Array.prototype[1];`,
);

agrees(
  "frozen and read-only elements, and a callback that changes the array",
  `${LOG}${SHOW}${KEYS}${HOLES}// Frozen and read only elements.
log("frozen reverse", function () { return Object.freeze([1, 2]).reverse(); });
log("frozen pop", function () { return Object.freeze([1, 2]).pop(); });
log("frozen push", function () { return Object.freeze([1, 2]).push(3); });
log("read only element", function () { var a = [2, 1]; Object.defineProperty(a, "0", { writable: false }); return a.sort(); });
log("fixed element pop", function () { var a = [2, 1]; Object.defineProperty(a, 1, { configurable: false }); return a.pop(); });
// A callback changes the array.
log("callback shrinks", function () { var a = [1, 2, 3, 4], t = ""; a.forEach(function (v) { t += v; a.length = 2; }); return t; });
log("callback grows", function () { var a = [1, 2], t = ""; a.map(function (v) { t += v; a.push(v); return v; }); return t + a.length; });
log("callback deletes", function () { var a = [1, 2, 3], t = ""; a.forEach(function (v, i) { t += v; delete a[i + 1]; }); return t; });`,
);

agrees(
  "an index with another receiver, on a primitive and on a proxy that a constructor or a prototype brings",
  `${LOG}${SHOW}${KEYS}var other = {};
log("Reflect.set receiver", function () { return [Reflect.set([1, 2], 1, "w", other), other[1], keys(other)].join(); });
log("Reflect.set receiver setter", function () { var o = { set 0(v) { trace += "s" + (this === other) + v; } }; return Reflect.set(o, 0, 5, other); });
log("Reflect.set read only", function () { return Reflect.set(Object.freeze([1]), 0, 2, {}); });
log("Reflect.set itself", function () { var a = [1]; return [Reflect.set(a, 0, 2, a), Reflect.set(a, 3, 4), a.length, a[0]].join(); });
log("Reflect.get receiver", function () { var o = { get 0() { return this === other; } }; return Reflect.get(o, 0, other); });
Object.defineProperty(String.prototype, "1", { configurable: true, set: function (v) { "use strict"; trace += typeof this + v; } });
Object.defineProperty(Number.prototype, "1", { configurable: true, set: function (v) { "use strict"; trace += typeof this + v; } });
log("string past its end", function () { var s = "a"; s[1] = 7; return s; });
log("string own index", function () { var s = "ab"; s[1] = 7; return s; });
log("strict string own index", function () { "use strict"; var s = "ab"; s[1] = 7; return s; });
log("number", function () { var n = 5; n[1] = 8; return n; });
log("strict number without a setter", function () { "use strict"; var n = 5; n[2] = 8; return n; });
var defined = "";
function Made() { return new Proxy({}, { defineProperty: function (t, k, d) { defined += typeof k + k + "=" + d.value + d.writable + ";"; return Reflect.defineProperty(t, k, d); } }); }
log("Array.from into a proxy", function () { var p = Array.from.call(Made, ["x", "y"]); return p[1] + p.length + defined; });
log("Array.of into a proxy", function () { defined = ""; var p = Array.of.call(Made, "x"); return p[0] + p.length + defined; });
log("Array.from into a refusing proxy", function () { return Array.from.call(function () { return new Proxy({}, { defineProperty: function () { return false; } }); }, [1]); });
log("proxy as prototype", function () {
  var o = Object.create(new Proxy({ 3: "three" }, { get: function (t, k, r) { trace += typeof k + String(k) + (r === o); return t[k]; } }));
  o[0] = "own";
  return [o[0], o[3], 3 in o, 0 in o, delete o[0], o[0]].join();
});`,
);

agrees(
  "entries by their index: an array, an array-like, a proxy and no object",
  `${LOG}${SHOW}${KEYS}function traced(target) {
  return new Proxy(target, { get: function (t, k) { trace += "g" + typeof k + String(k); return t[k]; } });
}
log("fromEntries", function () { var o = Object.fromEntries([["a", 1], { 0: "b", 1: 2 }, traced(["c", 3]), new String("de")]); return [keys(o), o.a, o.b, o.c, o.d].join(); });
log("fromEntries of no object", function () { return Object.fromEntries([1]); });
log("Map", function () { var m = new Map([["a", 1], traced(["c", 3])]); return [m.size, m.get("a"), m.get("c")].join(); });
log("groupBy", function () { var g = Object.groupBy([1, 2, 3, 4], function (n, i) { return i % 2 ? "odd" : "even"; }); return g.even.join() + "|" + g.odd.join(); });
log("match of an exec", function () {
  var r = /b/g, left = 2;
  r.exec = function () { return left-- ? traced(["m" + left]) : null; };
  return r[Symbol.match]("abab").join();
});
log("matchAll", function () { var all = ""; for (var m of "abcb".matchAll(/b/g)) all += m[0] + m.index; return all; });`,
);
