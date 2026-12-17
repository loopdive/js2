// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7839 — on the Prepared path a for-of over a dynamic value runs as %ArrayIteratorPrototype%.next does for an
// object whose iterator is the default array one (LengthOfArrayLike re-read each step, an ordinary [[Get]] per
// element), throws GetIterator's TypeError for `undefined`, `null` and (#8083) an object without @@iterator, and ends
// at the named run-time abort for anything else. (#8109) A program that may hold other iterators runs the protocol.
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import {
  abortBodies,
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;

// `j` takes its iterable as an untyped parameter: a dynamic carrier on the Prepared lane.
const J = 'function j(a) { var s = ""; for (let x of a) s = s + String(x) + ","; return s; }';

it.each([
  ["an array of mixed values", 'var out = j([1, "b", true, null]);'],
  ["holes, read as undefined", "var out = j([1, , 3]);"],
  ["an empty array", 'var out = j([]) + "|";'],
  [
    "a push inside the loop, visited",
    'function g(a) { var s = ""; for (let x of a) { s = s + String(x); if (a.length < 4) a.push(x + 1); } return s; }\nvar out = g([1]);',
  ],
  [
    "a shrink inside the loop, ending it",
    'function g(a) { var s = ""; for (let x of a) { s = s + String(x); a.length = 2; } return s; }\nvar out = g([1, 2, 3, 4]);',
  ],
  [
    "break and continue",
    'function g(a) { var s = ""; for (let x of a) { if (x === 2) continue; if (x === 4) break; s = s + String(x); } return s; }\nvar out = g([1, 2, 3, 4, 5]);',
  ],
  [
    "a labeled continue of an outer loop",
    'function g(a) { var s = ""; outer: for (let x of a) { for (let y of a) { if (y > x) continue outer; s = s + String(x) + String(y); } } return s; }\nvar out = g([1, 2, 3]);',
  ],
  // (#8109) A program holding TypedArrays iterates by the protocol steps, whose TypedArray walk reads its own length.
  ["a TypedArray, by its own length", "var out = j(new Int8Array([1, 2]));"],
  [
    "a return from inside the loop",
    "function g(a) { for (let x of a) { if (x > 1) return x; } return 0; }\nvar out = String(g([1, 5, 9]));",
  ],
])(
  "iterates %s like node",
  async (_, body) => {
    await agreesWithNode(`${J}\n${body}`);
  },
  SLOW,
);

it(
  "reads a hole through an inherited index getter, as node does",
  async () => {
    // node runs it in a fresh realm: it writes Array.prototype, which must not reach this worker.
    await agreesWithNode(
      `${J}\nObject.defineProperty(Array.prototype, "1", { get: function () { return "G"; }, configurable: true });\nvar out = j([1, , 3]);`,
      true,
      preparedOptions(),
      freshRealmOut,
    );
  },
  SLOW,
);

it(
  "binds a fresh element per iteration, as a closure sees it",
  async () => {
    await agreesWithNode(
      `function g(a) { var fs = []; for (let x of a) fs.push(function () { return x; }); return fs[0]() === 1 && fs[2]() === 3 ? "fresh" : "shared"; }
       var out = g([1, 2, 3]);`,
    );
  },
  SLOW,
);

it(
  "throws GetIterator's TypeError for undefined, null and an object without @@iterator",
  async () => {
    await agreesWithNode(
      `function t(v) { try { for (let x of v) {} return "no throw"; } catch (e) { return e instanceof TypeError ? "T" : "other"; } }
       var out = String(t(undefined)) + String(t(null)) + String(t({ a: 1 })) + String(t(function () {}));`,
    );
  },
  SLOW,
);

it(
  "iterates an ordinary object that inherits the default array iterator, like node",
  async () => {
    await agreesWithNode(
      `${J}\nvar o = Object.create(Array.prototype); o[0] = "a"; o[1] = "b"; o.length = 2;\nvar out = j(o);`,
    );
  },
  SLOW,
);

it.each([
  ["a string", 'j("ab");', "for-of over a string"],
  // node throws GetIterator's TypeError for a number; the realm does not read its wrapper's chain for `@@iterator`, so
  // it aborts rather than throw. The catch keeps node's run returning.
  ["a number", "try { j(5); } catch (e) {}", "for-of over a number"],
])(
  "ends %s at the named abort",
  async (_, body, reason) => {
    await abortsAtRunTime(`${J}\n${body}`, { ...preparedOptions(), ...runnerOptions() }, reason);
  },
  SLOW,
);

// `n` counts the steps: it converts no value, so a program holding function values still compiles.
const N = "function n(a) { var c = 0; for (let x of a) c = c + 1; return c; }";
const UNHELD = "the realm does not hold %Array.prototype%[Symbol.iterator]";

it.each([
  // No route re-prototypes an array on this path yet: `Object.setPrototypeOf` is refused at compile time, and a
  // `__proto__` write aborts before the loop.
  [
    "an array given another prototype",
    "var a = [1]; a.__proto__ = {}; try { n(a); } catch (e) {}",
    "member write '__proto__' of an object needs Object.prototype's accessor",
  ],
  // (#8109) Its own @@iterator runs, and stops at `[][Symbol.iterator]`.
  [
    "its own @@iterator",
    "var a = [1]; a[Symbol.iterator] = function () { return [][Symbol.iterator](); }; n(a);",
    UNHELD,
  ],
  // The realm holds neither %Array.prototype%[@@iterator] nor %ArrayIteratorPrototype%: reaching either aborts.
  [
    "an overridden Array.prototype[Symbol.iterator]",
    "Array.prototype[Symbol.iterator] = function () { return { next: function () { return { done: true }; } }; }; n([1]);",
    UNHELD,
  ],
  [
    // %ArrayIteratorPrototype% cannot even be reached to change its `next`: reading the array's iterator aborts.
    "a reach for %ArrayIteratorPrototype%",
    "function o() { var f = [][Symbol.iterator]; return 0; } o(); n([1]);",
    UNHELD,
  ],
])(
  "the realm stops before iterating an array with %s",
  async (_, body, reason) => {
    // node runs each in a fresh realm: one writes Array.prototype, which must not reach this worker.
    await abortsAtRunTime(`${N}\n${body}`, { ...preparedOptions(), ...runnerOptions() }, reason, (source) =>
      runInNewContext(source, {}),
    );
  },
  SLOW,
);

it(
  "refuses a var head, whose binding is the function's, not a per-iteration one",
  async () => {
    expect(
      await abortBodies(
        "function g(a) { var c = 0; for (var x of a) c = c + 1; return c; }\nvar out = String(g([1, 2]));",
      ),
    ).toEqual(["g: ir/from-ast: for-of over a dynamic value with a var head in g"]);
  },
  SLOW,
);

it(
  "iterates an iterable that names the head only as a property, like node",
  async () => {
    await agreesWithNode(
      'function g(o) { var s = ""; for (const x of o.x) s = s + String(x); return s; }\nvar out = g({ x: [1, 2] });',
    );
  },
  SLOW,
);

it.each([
  ["the head name", "function g(x) { var c = 0; for (let x of x) c = c + 1; return c; }"],
  ["the head name inside the iterable", "function g(x) { var c = 0; for (const x of [x]) c = c + 1; return c; }"],
  [
    "the head name beside a property of that name",
    "function g(x, o) { var c = 0; for (const x of [o.x, x]) c = c + 1; return c; }",
  ],
  [
    "the head name beside a parameter that shadows it",
    "function g(x) { var c = 0; for (const x of [(function (x) { return x; })(1), x]) c = c + 1; return c; }",
  ],
])(
  "refuses an iterable that reads %s (its TDZ), never a wrong answer",
  async (_, fn) => {
    expect(await abortBodies(`${fn}\nvar out = String(g([1, 2]));`)).toEqual([
      "g: ir/from-ast: for-of over a dynamic value with an iterable that reads the head name in g",
    ]);
  },
  SLOW,
);
