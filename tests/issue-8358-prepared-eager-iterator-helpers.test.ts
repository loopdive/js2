// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8358 — %Iterator%, %IteratorPrototype%'s accessors and the helpers that consume their iterator before they answer
// (§27.1.4: every, find, forEach, reduce, some, toArray) agree with node on the Prepared path.
import { describe, it } from "vitest";

import { agreesWithNode } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
const setup = `function* g() { yield 1; yield 2; yield 3; }
var IP = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));
var log = [];
function source() {
  return {
    get next() { log.push("get next"); return function () { log.push("next"); return { done: false, value: 1 }; }; },
    return: function () { log.push("return"); return {}; },
  };
}
function thrown(f) {
  try { f(); return "none"; } catch (e) { return e instanceof TypeError ? "TypeError" : String(e); }
}
`;

describe("#8358 %Iterator% and the eager iterator helpers", () => {
  it.each([
    [
      "%Iterator% is the constructor the accessor answers, with the tag Iterator",
      `var I = IP.constructor;
var out = [typeof I, I.name, I.length, I.prototype === IP, IP[Symbol.toStringTag], typeof I.from,
  Object.prototype.toString.call(IP), g().constructor === I, typeof Object.getOwnPropertyDescriptor(IP, "constructor").get].join();`,
    ],
    [
      "Object.prototype.toString of an heir of %IteratorPrototype%",
      `var t = Object.prototype.toString;
var out = [t.call(Object.create(IP)), t.call(Object.create(Object.create(IP))), t.call(g())].join();`,
    ],
    [
      "each helper's answer over a generator and an array iterator",
      `var out = [g().toArray(), g().every(function (x) { return x < 3; }), g().every(function (x) { return x < 4; }),
  g().some(function (x) { return x > 2; }), g().some(function (x) { return x > 3; }),
  g().find(function (x, i) { return i === 1; }), String(g().find(function () { return false; })),
  g().reduce(function (a, b) { return a + b; }), g().reduce(function (a, b, i) { return a + b + i; }, "x"),
  g().reduce(function (a, b) { return a + b; }, undefined),
  [4, 5].values().some(function (x) { return x === 5; }), [4, 5].values().toArray().length,
  String(g().forEach(function (x, i) { log.push(x + ":" + i); })), log].join("|");`,
    ],
    [
      "a search that stops closes the iterator once and reads no further value",
      `var out = [IP.find.call(source(), function () { return 1; }), IP.some.call(source(), function () { return 1; }),
  IP.every.call(source(), function () { return 0; }), log].join();`,
    ],
    [
      "a callback that throws or is not callable closes the iterator; the latter does not read next",
      `var out = [thrown(function () { IP.forEach.call(source(), function () { throw 7; }); }), log.join(";"),
  thrown(function () { IP.reduce.call(source(), 1); }), log.join(";"),
  thrown(function () { IP.toArray.call(3); }), thrown(function () { IP.some.call(3, function () {}); }),
  thrown(function () { [].values().reduce(function () {}); })].join();`,
    ],
    [
      "a stopped search takes `return` as null, throwing or answering a non-object; a throwing callback wins over it",
      `function over(end) { return { next: function () { return { done: false, value: 1 }; }, return: end }; }
function yes() { return true; }
var out = [null, function () { throw 8; }, function () { return 3; }, 4].map(function (end) {
  return thrown(function () { log.push(IP.some.call(over(end), yes)); }) + "/" +
    thrown(function () { IP.some.call(over(end), function () { throw 7; }); });
}).join() + log;`,
    ],
    [
      "a throwing or non-object step, and a throwing done or value, do not close the iterator",
      `function over(step) { return { next: step, return: function () { log.push("return"); return {}; } }; }
var out = [function () { throw 1; }, function () { return 2; }, function () { return { get done() { throw 3; } }; },
  function () { return { done: false, get value() { throw 4; } }; }].map(function (step) {
  return thrown(function () { IP.toArray.call(over(step)); }) + "/" +
    thrown(function () { IP.find.call(over(step), function () {}); });
}).join() + log.length;`,
    ],
    [
      "the descriptors of the helpers and of %IteratorPrototype%'s accessors",
      `function shape(o, k) {
  var d = Object.getOwnPropertyDescriptor(o, k);
  return [typeof d.value, typeof d.get, typeof d.set, d.writable, d.enumerable, d.configurable].join(":");
}
var out = ["every", "find", "forEach", "reduce", "some", "toArray"].map(function (k) {
  return shape(IP, k) + IP[k].name + IP[k].length;
}).join() + shape(IP, "constructor") + shape(IP, Symbol.toStringTag) + shape(IP.constructor, "prototype");`,
    ],
  ])("%s", (_, body) => agreesWithNode(setup + body), SLOW);
});
