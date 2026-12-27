// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9598: a step over a generator makes no result object, and one over a dense array asks neither for the iterator nor
// for a property by name. Each program is checked against node.
import { describe, expect, it } from "vitest";
import { arrayIterationIsRealms } from "../src/ir/realm/pristine-prototypes.js";
import { decodeLibrary } from "../src/compiler/program-library.js";
import { compileRealmLibrary } from "../src/test262/compile-realm-library.js";
import { ts } from "../src/ts-api.js";
import { compileOnLibrary } from "./helpers/program-on-library.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;

const PRELUDE = `"use strict";
var log = [], out = "";
function put(v) { out += (typeof v === "object" && v !== null ? JSON.stringify(v) : typeof v + String(v)) + ";"; }
function error(f) { try { put(f()); } catch (e) { put(e instanceof Error ? e.name : e); } }
function list(it) { var all = []; for (const x of it) all.push(String(x)); return all.join("-"); }
function parts(it) { const [a, b = 9, ...c] = it; return a + "|" + b + "|" + c.length + c; }
function two(it) { const [a, b] = it; return typeof a + a + "|" + typeof b + b; }
function first(it) { for (const x of it) return x; return "none"; }
function* g(n) { try { for (let i = 0; i < n; i++) yield i; return "end"; } finally { log.push("f" + n); } }
`;

const GENERATORS = `
[0, 1, 2, 5].forEach(function (n) { put(list(g(n))); put(parts(g(n))); put(two(g(n))); put(first(g(n))); put([...g(n), n]); put(Array.from(g(n))); });
put([...new Set(g(3))]); put(Math.max(...g(4))); put(log); log = [];
var begun = g(4); put(begun.next()); put(list(begun)); put(list(begun)); put(begun.next());
function* odd() { put(yield undefined); put(yield null); put(yield [1]); yield { done: true, value: 5 }; }
put(list(odd())); put(two(odd()));
function* bad() { yield 1; throw new RangeError(); }
error(function () { return list(bad()); }); error(function () { return two(bad()); }); error(function () { return [...bad()]; });
function* self() { yield 1; yield list(me); }
var me = self(); error(function () { return list(me); });
error(function () { for (const x of g(3)) throw "body" + x; });
outer: for (const x of g(3)) { for (const y of g(3)) { if (y === 1) continue outer; if (x === 2) break outer; put(x + "," + y); } }
put(log);
function* nested() { for (const x of g(2)) for (const [y, z] of [[x, 1], [x, 2]]) yield x + y * z; }
put(list(nested()));
var patched = g(3); patched.next = function () { return { done: ++this.n > 2, value: this.n }; }; patched.n = 0;
put(list(patched));
`;

const ARRAYS = `
class More extends Array { get last() { return this[this.length - 1]; } }
var more = new More(); more.push(1, 2, 3);
var grown = [1, 2]; grown[5] = 6;
var far = [1]; far[5000000] = 1; far.length = 3;
var getter = [1, 2, 3]; Object.defineProperty(getter, 1, { get: function () { log.push("get"); return 7; } });
var short = [1, 2, 3, 4]; short.length = 2;
function args() { return arguments; }
[[], [4], [1, 2, 3], [null, undefined], [undefined, 1, , 2], [,], ["a", { b: 1 }], [[1, 2], [3]], more, grown, far, getter, short, new Array(3),
  Object.freeze([5, 6]), args(7, 8), "x\\u{1F600}y", new Uint8Array([4, 5]), new Set([1, 2]), new Map([[1, 2]]), g(2)].forEach(function (a) {
  put(list(a)); put(parts(a)); put(two(a)); put(first(a)); put([...a].length); put(Array.from(a).length);
});
[undefined, null, 5, {}, true, { length: 1, 0: 1 }, function () {}].forEach(function (a) { error(function () { return list(a); }); error(function () { return two(a); }); });
var living = [1, 2, 3]; for (const x of living) { put(x); if (living.length < 6) living.push(x * 10); }
living = [1, 2, 3, 4]; for (const x of living) { put(x); living.pop(); }
living = [1, 2, 3, 4]; for (const x of living) { put(x); if (x === 1) living.shift(); if (x === 3) living[1] = { toString: function () { return "o"; } }; }
living = [1, 2, 3, 4]; for (const x of living) { put(x); if (x === 2) living = null; }
var sum = 0; for (const [a, [b, c = 3]] of [[1, [2]], [3, [4, 5]]]) sum += a * b * c; put(sum);
var p, q; [p, q] = [1, 2]; [p, q] = [q, p]; put(p + "," + q);
put(log);
`;

const ROWS: readonly (readonly [string, string])[] = [
  ["generators", GENERATORS],
  ["generators beside a program's own iterators", `var key = Symbol.iterator; put(typeof [][key]);${GENERATORS}`],
  [
    "generators that delegate",
    `function* all(x) { yield* x; yield* g(2); }${GENERATORS} put(list(all([1, 2]))); put([...all(g(1))]);`,
  ],
  [
    "results that a delegate made itself",
    `var results = [{ get value() { log.push("value"); return 1; }, get done() { log.push("done"); return 0; } }, { done: 1, get value() { log.push("last"); } }];
var i = 0, own = { [Symbol.iterator]: function () { return { next: function () { return results[i++]; } }; } };
function* all() { yield* own; }
put(list(all())); i = 0; put([...all()]); i = 0; put(two(all())); put(log);`,
  ],
  [
    "a replaced next of the generators, and that next on other objects",
    `var proto = Object.getPrototypeOf(Object.getPrototypeOf(g(1))), next = proto.next;
function by(method, object) { return { [Symbol.iterator]: function () { return { next: method.bind ? method : next, __proto__: object }; } }; }
put(list(g(2))); error(function () { return list(by(next, {})); }); error(function () { return [...by(next, null)]; });
proto.next = function () { log.push("next"); return next.call(this); };
put(list(g(2))); put([...g(2)]); proto.next = next; put(list(g(2))); proto.next = 5; error(function () { return list(g(2)); }); put(log);`,
  ],
  ["arrays and what else is iterated", ARRAYS],
  ["the same with a symbol at hand", `var key = Symbol.iterator; put(typeof [][key]);${ARRAYS}`],
  [
    "a replaced iterator of all arrays",
    `Array.prototype[Symbol.iterator] = function () { return g(2); };\nput(list([7])); put(two([7])); put([...[7]]);`,
  ],
  [
    "a replaced iterator of one array and of a class of arrays",
    `var one = [7, 8]; one[Symbol.iterator] = function () { return g(1); };
class Own extends Array { *[Symbol.iterator]() { yield "own"; } }
var own = new Own(); own.push(1);
put(list(one)); put(two(one)); put(list(own)); put([...own]); put(list([1, 2]));`,
  ],
  [
    "a replaced next of the iterators of arrays",
    `Object.getPrototypeOf([].values()).next = function () { return { done: true }; };
put(list([1, 2])); put(two([1, 2])); put([...[1, 2]]);`,
  ],
  [
    "indices on Array.prototype",
    `Array.prototype[1] = "p"; put(list([1, , 3])); put(two([1])); put(two([1, , 3])); delete Array.prototype[1]; put(two([1, , 3]));`,
  ],
];

describe("#9598 steps of an iteration", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => {
      await agreesWithNode(PRELUDE + source, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it(
    "a library compiled ahead iterates arrays as the program on it says",
    async () => {
      const library = await compileRealmLibrary(
        `Math.list = function (a) { var all = "", x; for (x of a) all += x; [x] = a; return all + x + [...a]; };`,
        { scriptGoal: true, fileName: "test.js" },
      );
      const program = `Array.prototype[Symbol.iterator] = function* () { yield 9; };
if (Math.list([1, 2]) !== "999") throw new Error(Math.list([1, 2]));`;
      const result = await compileOnLibrary(program, decodeLibrary(library));
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      expect(() => new WebAssembly.Instance(new WebAssembly.Module(result.binary), {})).not.toThrow();
    },
    SLOW,
  );

  it("arrays are only walked by index where no code can replace how they are iterated", () => {
    const isRealms = (...texts: string[]): boolean =>
      arrayIterationIsRealms(
        texts.map((text, i) => ts.createSourceFile(`f${i}.js`, text, ts.ScriptTarget.ES2022, true)),
        ts.isNumericLiteral,
      );
    expect(
      isRealms("function* g() { yield 1; } for (const [a, b] of [[1, 2]]) g(a, b);", "[].push(1); [1][0] = 2;"),
    ).toBe(true);
    for (const changing of [
      "const key = Symbol.iterator;",
      "Object.getOwnPropertySymbols(x);",
      "Reflect.ownKeys(x);",
      "new Proxy(x, {});",
      "Array.prototype.next = f;",
      "Iterator.prototype.return = f;",
      "const P = globalThis.Iterator.prototype; P[k] = f;",
      "class I extends Iterator { static p() { return super.prototype; } }",
      "Object.prototype.return = f;",
      "Object.getPrototypeOf([].values()).next = f;",
      "Object.setPrototypeOf(x, y);",
      "x.__proto__ = y;",
      "eval(x);",
    ])
      expect([changing, isRealms("[1];", changing)]).toEqual([changing, false]);
  });
});
