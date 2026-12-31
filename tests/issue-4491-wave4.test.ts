// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode, itCompletesAsNode } from "./helpers/answers-as-node.js";

describe("#4491 wave-4 — vec identity at a monomorphic parameter", () => {
  itAnswersAsNode([
    [
      "runs an array-index SETTER through a narrowed parameter",
      `var seen = 0;
var arr = [];
function writeThrough(obj, name, value) { obj[name] = value; }
Object.defineProperties(arr, {
  "0": {
    set: function (v) { seen = v; },
    get: function () { return seen; },
    enumerable: true
  }
});
arr[0] = 7;
var K = "";
for (var i = 0; i < 1; i++) K = String(i);
writeThrough(arr, K, 101);
export function main() {
  return (seen === 101 && arr[0] === 101) ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "a frozen array element is neither writable nor deletable",
      `function poke(obj, name, value) { obj[name] = value; }
function drop(obj, name) { return delete obj[name]; }
export function main() {
  var arr = [7, 8, 9];
  Object.freeze(arr);
  var k = "";
  for (var i = 0; i < 1; i++) k = String(i);
  var wThrew = 0;
  try { poke(arr, k, 42); } catch (e) { wThrew = 1; }
  var afterWrite = arr[0];
  var dThrew = 0;
  try { drop(arr, k); } catch (e) { dThrew = 1; }
  var afterDelete = arr[0];
  var d = Object.getOwnPropertyDescriptor(arr, "0");
  return (wThrew === 1 && dThrew === 1 && afterWrite === 7 && afterDelete === 7 &&
          d.writable === false && d.configurable === false &&
          d.enumerable === true && d.value === 7) ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "a frozen arguments-object index is neither writable nor deletable",
      `function poke(obj, name, value) { obj[name] = value; }
export function main() {
  var argObj = (function () { return arguments; }(1, 2, 3));
  Object.freeze(argObj);
  var k = "";
  for (var i = 0; i < 1; i++) k = String(i);
  var threw = 0;
  try { poke(argObj, k, 99); } catch (e) { threw = 1; }
  var d = Object.getOwnPropertyDescriptor(argObj, "0");
  return (threw === 1 && argObj[0] === 1 && d.writable === false &&
          d.configurable === false && d.value === 1) ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "accepts `{get: <var holding undefined>}` and keeps the existing setter",
      `var wrote = 0;
var o = {};
var setter = function (x) { wrote = x; };
var getter = undefined;
var desc = { get: getter };
var threw = 0;
Object.defineProperty(o, "foo", { set: setter });
try {
  Object.defineProperty(o, "foo", desc);
} catch (e) {
  threw = 1;
}
export function main() {
  o.foo = 5;
  var d = Object.getOwnPropertyDescriptor(o, "foo");
  return (threw === 0 && wrote === 5 && d.set === setter &&
          d.get === undefined && d.configurable === false) ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "an `undefined`-initialized var can hold an object afterwards",
      `var o = {};
var o2 = undefined;
export function main() {
  o2 = Object.preventExtensions(o);
  var same = (o2 === o);
  var ext = Object.isExtensible(o2);
  var threw = 0;
  try {
    Object.defineProperty(o2, "fresh", { value: 1 });
  } catch (e) {
    threw = 1;
  }
  return (same === true && ext === false && threw === 1 &&
          Object.prototype.hasOwnProperty.call(o, "fresh") === false) ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "Object.freeze does not hide an array element from hasOwnProperty",
      `function drop(obj, name) { return delete obj[name]; }
export function main() {
  var sink = [1, 2];
  var kk = "";
  for (var j = 0; j < 1; j++) kk = String(j);
  drop(sink, kk);
  var arr = [7, 8, 9];
  var before = Object.prototype.hasOwnProperty.call(arr, "0");
  Object.freeze(arr);
  var after = Object.prototype.hasOwnProperty.call(arr, "0");
  return (before === true && after === true) ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "an array index at 2^32-2 bumps length to 2^32-1",
      `export function main() {
  var arr = [];
  Object.defineProperty(arr, 4294967294, { value: 100 });
  return (arr.length === 4294967295 && arr[4294967294] === 100) ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "a string value defined on a numeric array is read back",
      `var arr = [1, 2, 3];
Object.defineProperty(arr, "length", { writable: false });
Object.defineProperties(arr, { "1": { value: "abc" } });
export function main() {
  return (arr[0] === 1 && arr[1] === "abc" && arr[2] === 3) ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "keeps a non-index numeric-looking property out of length",
      `export function main() {
  var arr = [];
  Object.defineProperties(arr, { "4294967295": { value: 100 } });
  return (arr.length === 0 && arr[4294967295] === 100) ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "keeps compatible data descriptors on the dense numeric carrier",
      `export function main() {
  var arr = [1, 2, 3];
  Object.defineProperties(arr, { "1": { value: 42 } });
  return (arr.length === 3 && arr[0] === 1 && arr[1] === 42 && arr[2] === 3) ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "a far-index define leaves the intervening slots as holes",
      `export function main() {
  var obj = [1, , 3, , 5];
  Object.defineProperty(obj, 5, { value: 7, enumerable: false, configurable: true });
  Object.defineProperty(obj, 10000, { value: "X", enumerable: true, configurable: true });
  var arr = Object.keys(obj);
  return (arr.length === 4 && arr[3] === "10000") ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "a String object's index reads through a dynamic receiver",
      `function readThrough(obj, name) { return obj[name]; }
export function main() {
  var s = new String("abc");
  var k = "";
  for (var i = 0; i < 1; i++) k = String(i);
  var empty = new String();
  return (readThrough(s, k) === "a" &&
          typeof readThrough(empty, k) === "undefined") ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      'typeof a host-only global is "undefined" in standalone',
      `export function main() {
  if (typeof document !== "undefined" &&
      typeof document.createElement === "function") {
    document.createElement("form");
    return 0;
  }
  return 1;
}`,
      { main: [] },
    ],
    [
      "an INHERITED accessor `value` field is honored by ToPropertyDescriptor",
      `export function main() {
  var obj = { property: 120 };
  var proto = {};
  Object.defineProperty(proto, "value", { set: function () {} });
  var ConstructFun = function () {};
  ConstructFun.prototype = proto;
  var child = new ConstructFun();
  Object.defineProperty(obj, "property", child);
  return (Object.prototype.hasOwnProperty.call(obj, "property") &&
          typeof obj.property === "undefined") ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "keeps an inline data descriptor's numeric value on the fast path",
      `export function main() {
  var obj = { property: 120 };
  Object.defineProperty(obj, "property", { value: 42 });
  return (typeof obj.property === "number" && obj.property === 42) ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "Date.now is an own, writable, non-enumerable, configurable data property",
      `function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
export function main() {
  var present = hasOwn(Date, "now");
  var names = Object.getOwnPropertyNames(Date);
  var found = false;
  for (var i = 0; i < names.length; i++) { if (names[i] === "now") { found = true; } }
  var d = Object.getOwnPropertyDescriptor(Date, "now");
  var d2 = Object.getOwnPropertyDescriptor(Date, "now");
  return (present === true && found === true &&
          typeof d.value === "function" && d.value === d2.value &&
          d.writable === true && d.enumerable === false &&
          d.configurable === true) ? 1 : 0;
}`,
      { main: [] },
    ],
  ]);
});

describe("#4491 a store to an element that has only a getter", () => {
  itCompletesAsNode({
    "is ignored in sloppy code": `var arr = [], calls = 0;
function readThrough(obj, name) { return obj[name]; }
Object.defineProperty(arr, "1", { get: function () { calls++; return 3; }, configurable: true });
arr[1] = 4;
if (readThrough(arr, String(1)) !== 3 || calls !== 1) throw new Error("" + calls);`,
  });
});
