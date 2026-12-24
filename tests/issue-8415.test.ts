// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8415 — Array.fromAsync (§23.1.2.1) on the Prepared path. Each program prints as node does, lines numbered by
// microtask, so that a missing or an extra await changes the output.
import { afterEach, expect, it, vi } from "vitest";
import { TICKS, preparedLines, printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

// `list` prints an array; `steps` is an iterable that logs its protocol, `answers` its iterator's `return`.
const PRELUDE = `${TICKS}function say(s) { print(tick + " " + s); }
function show(a) { return (Array.isArray(a) ? "array" : typeof a) + " " + a.length + " " + Array.prototype.join.call(a, "/"); }
function list(name, promise) { on(name, promise.then(show)); }
function steps(kind, step, answers) {
  var n = 0, it = {}, iterable = {};
  it.next = function () { say("next " + arguments.length); n++; return step(n); };
  if (answers) it.return = function () { say("return " + arguments.length); return answers(); };
  iterable[Symbol[kind]] = function () { say("open " + kind); return it; };
  return iterable;
}
function two(n) { return { value: n, done: n > 2 }; }
function ended() { return {}; }
`;
const agrees = (what: string, program: string) =>
  it(what, async () => printsAsNode(`${PRELUDE}${program} ticks(40);`), SLOW);

agrees(
  "an array of values, promises and thenables, a string, a Set, a generator, an async iterable",
  `var thenable = { then: function (r) { say("then"); r("t"); } };
list("array", Array.fromAsync([1, Promise.resolve(2), thenable])); list("empty", Array.fromAsync([]));
list("string", Array.fromAsync("ab")); list("set", Array.fromAsync(new Set([1, 2])));
list("generator", Array.fromAsync((function* () { yield 1; yield Promise.resolve(2); })()));
list("async", Array.fromAsync((async function* () { yield 1; yield 2; })()));
list("both", Array.fromAsync(steps("asyncIterator", two, ended)));
list("sync", Array.fromAsync(steps("iterator", two, ended)));`,
);

agrees(
  "the mapper is called with the receiver, the awaited value and the index, and its answer is awaited",
  `var self = { factor: 10 };
function map(v, i) { say("map " + v + " " + i + " " + arguments.length + " " + this.factor); return Promise.resolve(v * this.factor); }
list("array", Array.fromAsync([1, Promise.resolve(2)], map, self));
list("async", Array.fromAsync(steps("asyncIterator", two), map, self));
list("like", Array.fromAsync({ length: 2, 0: 1, 1: Promise.resolve(2) }, map, self));
list("undefined", Array.fromAsync([1, 2], undefined));`,
);

agrees(
  "an array-like is read by index, a missing element and a length that converts included",
  `list("like", Array.fromAsync({ length: 3, 0: "a", 2: Promise.resolve("c") }));
list("text", Array.fromAsync({ length: "2", 0: 1, 1: 2, 2: 3 })); list("none", Array.fromAsync({}));
list("function", Array.fromAsync(function (a, b) {}));
var logged = { get length() { say("length"); return 2; }, get 0() { say("get 0"); return 1; }, get 1() { say("get 1"); return 2; } };
list("order", Array.fromAsync(logged));
on("rejects", Array.fromAsync({ length: 2, 0: Promise.reject("r"), get 1() { say("not read"); return 1; } }));`,
);

agrees(
  "the receiver constructs the result: without arguments for an iterable, with the length for an array-like",
  `function C() { say("C " + arguments.length + " " + arguments[0]); }
list("iterable", Array.fromAsync.call(C, [1, 2])); list("like", Array.fromAsync.call(C, { length: 1, 0: 3 }));
list("undefined", Array.fromAsync.call(undefined, [1])); list("object", Array.fromAsync.call({}, [2]));
var fromAsync = Array.fromAsync; list("value", fromAsync([3]));
Array.fromAsync.call(C, [1]).then(function (c) { say(c instanceof C); });`,
);

// Without the prelude: a symbol's items abort where a program reads `Symbol` by a computed name, for Array.from too.
it(
  "a primitive is the array-like of its object",
  async () =>
    printsAsNode(`${TICKS}function size(name, source) { on(name, Array.fromAsync(source).then(function (a) { return a.length; })); }
size("number", 5); size("boolean", true); size("symbol", Symbol()); size("bigint", 5n);
Number.prototype.length = 1; Number.prototype[0] = "own"; on("read", Array.fromAsync(5).then(function (a) { return a[0]; })); ticks(9);`),
  SLOW,
);

agrees(
  "the function taken out of Array by a pattern",
  `var { fromAsync } = Array; list("variable", fromAsync([1, 2]));
function call({ fromAsync: from }) { return from([3]); } list("parameter", call(Array));`,
);

agrees(
  "a throw of the mapper, of the mapped promise or of the definition closes the iterator, one before it does not",
  `function thrower() { throw "map"; } function rejecter() { return Promise.reject("mapped"); }
on("throws", Array.fromAsync(steps("asyncIterator", two, ended), thrower));
on("rejects", Array.fromAsync(steps("asyncIterator", two, ended), rejecter));
on("sync throws", Array.fromAsync(steps("iterator", two, ended), thrower));
function Bad() { throw "construct"; }
on("construct", Array.fromAsync.call(Bad, steps("asyncIterator", two, ended)));
function Fixed() { Object.defineProperty(this, "0", { value: 0 }); }
on("define", Array.fromAsync.call(Fixed, steps("asyncIterator", two, ended)));`,
);

agrees(
  "every error rejects the promise: a bad argument, mapper, iterator method or iterator",
  `on("none", Array.fromAsync()); on("null", Array.fromAsync(null)); on("mapper", Array.fromAsync([], 1));
on("method", Array.fromAsync({ [Symbol.asyncIterator]: 1 })); on("sync method", Array.fromAsync({ [Symbol.iterator]: 1 }));
on("iterator", Array.fromAsync({ [Symbol.asyncIterator]: function () { return 1; } }));
var order = { get [Symbol.asyncIterator]() { say("not read"); } }; on("order", Array.fromAsync(order, 1));
var absent = { [Symbol.asyncIterator]: null, [Symbol.iterator]: undefined, length: 1, 0: "x" }; list("absent", Array.fromAsync(absent));`,
);

agrees(
  "the function's name, length and property, and a promise of %Promise%",
  `var d = Object.getOwnPropertyDescriptor(Array, "fromAsync");
say(Array.fromAsync.name + " " + Array.fromAsync.length + " " + d.writable + d.enumerable + d.configurable);
say(Object.getPrototypeOf(Array.fromAsync([])) === Promise.prototype); say(Array.hasOwnProperty("fromAsync"));
try { new Array.fromAsync([]); } catch (e) { say(e.name); }`,
);

// V8 closes the iterator after these errors too, a job later, and never settles where that close throws. §23.1.2.1 step
// 3.j closes it only for the mapper, the mapped promise and the definition.
it(
  "an error of the protocol or of `length` leaves the iterator open, and the mapper's error wins over the close's",
  async () => {
    const program = `function Sized() { Object.defineProperty(this, "length", { value: 9 }); }
on("next", Array.fromAsync(steps("asyncIterator", function () { throw "next"; }, ended)));
on("element", Array.fromAsync([Promise.reject("element")]));
on("answer", Array.fromAsync(steps("asyncIterator", function () { return 1; }, ended)));
on("length", Array.fromAsync.call(Sized, steps("asyncIterator", function () { return { done: true }; }, ended)));
on("close", Array.fromAsync(steps("asyncIterator", two, function () { throw "close"; }), function () { throw "map"; }));`;
    const lines = await preparedLines(`${PRELUDE}${program} ticks(9);`);
    expect(lines.filter((line) => !/ (open|next 0)/.test(line))).toEqual([
      "0 next threw next",
      "0 return 0",
      "1 answer threw TypeError",
      "1 length threw TypeError",
      "1 close threw map",
      "2 element threw element",
    ]);
  },
  SLOW,
);
