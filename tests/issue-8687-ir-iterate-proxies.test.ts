// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8687) A proxy is iterated and read as an array-like by its traps on the Prepared path, each program's printed lines
// against node's. `traced` prints every key read, so a missing, extra or misplaced read shows.
import { afterEach, describe, it } from "vitest";
import { yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { prints, printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(yieldToRpc);

const TRACED = `
function traced(name, target) {
  return new Proxy(target, { get: function (t, key) { print(name + " " + String(key)); return t[key]; } });
}
`;

describe("#8687 iteration of a proxy", { timeout: 300_000 }, () => {
  it("iterates a proxy of an array: for-of, destructuring, Array.from, Promise.all", () =>
    printsAsNode(`${TRACED}
for (var v of traced("loop", [5, 6])) print(v);
var [a, b] = traced("pattern", [1, 2]);
print(a + b);
print(Array.from(traced("from", [3, 4])).join());
Promise.all(traced("all", [7, 8])).then(function (values) { print(values.join()); });
`));

  it("reads a proxy without @@iterator as an array-like, or refuses it", () =>
    printsAsNode(`${TRACED}
var items = { length: 2, 0: 3, 1: 4 };
print(Array.from(traced("from", items)).join());
print(new Uint8Array(traced("typed", items)).join());
print(Uint8Array.from(traced("typed from", items)).join());
try { for (var v of traced("loop", items)) print(v); } catch (e) { print(e instanceof TypeError); }
`));

  it("runs an iterator that is a proxy, whose results are proxies, and closes it", () =>
    printsAsNode(`${TRACED}
var n = 0;
var iterator = {
  next: function () { return traced("result", { value: n, done: n++ > 1 }); },
  "return": function () { print("closed"); return {}; }
};
var iterable = {};
iterable[Symbol.iterator] = function () { return traced("iterator", iterator); };
for (var v of iterable) { print(v); if (v === 1) break; }
`));

  it("fills a Map and a Set from a proxy, and a Map and an object from entries that are proxies", () =>
    printsAsNode(`${TRACED}
var entry = traced("entry", [1, 2]);
var entries = [entry];
print(new Map(traced("map", entries)).get(1));
print(Object.fromEntries(entries)[1]);
var values = [1, 1, 2];
print(new Set(traced("set", values)).size);
`));

  it("runs `for await` over a proxy of an array, and over an async iterator that is a proxy and is closed", () =>
    printsAsNode(`${TRACED}
var n = 0;
var iterator = {
  next: function () { return Promise.resolve({ value: n, done: n++ > 1 }); },
  "return": function () { print("closed"); return Promise.resolve({}); }
};
var iterable = {};
iterable[Symbol.asyncIterator] = function () { return traced("iterator", iterator); };
var run = async function () {
  for await (var v of traced("array", [1, 2])) print(v);
  for await (var w of traced("iterable", iterable)) { print(w); if (w === 1) break; }
};
run().then(function () { print("end"); });
`));

  // Node 24 has no Iterator.concat: the lines are those of §27.1.3.2.1, `done` then `value` of each result, once.
  it("concatenates an iterable whose iterator's results are proxies", () =>
    prints(
      `${TRACED}
var n = 0;
var iterable = {};
iterable[Symbol.iterator] = function () {
  return { next: function () { return traced("result", { value: n, done: n++ > 1 }); } };
};
var Iterators = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())).constructor;
for (var v of Iterators.concat(iterable, [5])) print(v);
`,
      ["result done", "result value", "0", "result done", "result value", "1", "result done", "5"],
    ));
});
