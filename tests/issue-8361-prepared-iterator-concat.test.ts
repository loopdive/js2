// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8361 — Iterator.concat (§27.1.3.2.1) on the Prepared path. Node 22 has no Iterator.concat, so each program asserts the
// log the specification's steps give, which JavaScriptCore (bun 1.4.4) gives too.
import { afterEach, describe, expect, it, vi } from "vitest";

import { agreesWithNode, freshRealmOut, preparedOptions, runPrepared } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const setup = `var I = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())).constructor;
var log = [];
function note(x) { log.push(String(x)); }
function thrown(f) { try { f(); return "none"; } catch (e) { return e instanceof TypeError ? "TypeError" : String(e); } }
function of(n, tag) {
  return { [Symbol.iterator]: function () {
    var i = 0;
    log.push(tag + "o" + arguments.length);
    return {
      next: function () { log.push(tag + "n"); i = i + 1; return { value: tag + i, done: i > n }; },
      return: function () { log.push(tag + "r"); return {}; }
    };
  } };
}
function from(next, close) { return { [Symbol.iterator]: function () { return { next: next, return: close }; } }; }
function forever() { return { done: false }; }
function all(x) { var r, s = []; while (!(r = x.next()).done) s.push(String(r.value)); return s.join(); }
function* g() { try { yield 1; yield 2; } finally { log.push("fin"); } }
`;

describe("#8361 Iterator.concat", () => {
  it.each([
    [
      "opens each iterable when the one before is done, in order",
      `note(all(I.concat(of(2, "a"), of(0, "b"), of(1, "c")))); note(all(I.concat())); note(I.concat().next().value);`,
      "ao0 an an an bo0 bn co0 cn cn a1,a2,c1  undefined",
    ],
    [
      "iterates arrays, a generator, an array iterator, a String object and a function",
      `function f() {} f[Symbol.iterator] = function () { return [this === f][Symbol.iterator](); };
note(all(I.concat([1, 2], [], g(), [3].values(), new String("xy"), f)));`,
      "fin 1,2,1,2,3,x,y,true",
    ],
    ["iterates a collection", `note(all(I.concat(new Set([5, 6]))));`, "5,6"],
    ["iterates a TypedArray", `note(all(I.concat(new Uint8Array([9]))));`, "9"],
    [
      "return closes the open iterator once, and none before the first next",
      `var c = I.concat(of(3, "a"), of(3, "b")); c.next(); note(c.return().done); note(c.return().done); note(c.next().done);
c = I.concat(of(3, "c")); note(c.return().value); note(c.next().done); c = I.concat(of(1, "d"), of(3, "e")); c.next(); c.next(); c.return();`,
      "ao0 an ar true true true undefined true do0 dn dn eo0 en er",
    ],
    [
      "checks its arguments in order as it is called, and reads each method once",
      `[undefined, null, true, 1, "s", Symbol(), {}, { [Symbol.iterator]: 1 }, { [Symbol.iterator]: null }].forEach(function (v) { note(thrown(function () { I.concat(of(1, "a"), v); })); });
var gets = 0; var o = { get [Symbol.iterator]() { gets++; return function () { note(this === o); return [gets][Symbol.iterator](); }; } };
var c = I.concat(o, o); note(gets); note(all(c)); note(gets); note(thrown(function () { I.concat(o, null, { get [Symbol.iterator]() { throw "read"; } }); })); note(gets);`,
      `${"TypeError ".repeat(9)}2 true true 2,2 2 TypeError 3`,
    ],
    [
      "opens an iterable whose method is a proxy of a function",
      `var o = {}; o[Symbol.iterator] = new Proxy(function () { return [this === o, 2][Symbol.iterator](); }, {}); note(all(I.concat(o, [3])));`,
      "true,2,3",
    ],
    [
      "refuses an iterable whose method is a proxy of a plain object",
      `note(thrown(function () { I.concat({ [Symbol.iterator]: new Proxy({}, {}) }); }));`,
      "TypeError",
    ],
    [
      "what opening, next, done, value or the close throws ends it and closes nothing more",
      `var closed = function () { log.push("closed"); return {}; };
[{ [Symbol.iterator]: function () { return 1; } }, { [Symbol.iterator]: function () { throw "open"; } }, from(function () { return 1; }, closed), from(function () { throw "next"; }, closed),
  from(function () { return { get done() { throw "done"; } }; }, closed), from(function () { return { done: false, get value() { throw "value"; } }; }, closed)].forEach(function (s) {
  var c = I.concat(s, [2]); note(thrown(function () { c.next(); })); note(c.next().done);
});
note(I.concat(from(function () { return { done: true, get value() { throw "value"; } }; }, closed)).next().done);
[function () { return 1; }, function () { throw "return"; }].forEach(function (close) { var c = I.concat(from(forever, close)); c.next(); note(thrown(function () { c.return(); })); note(c.next().done); });`,
      "TypeError true open true TypeError true next true done true value true true TypeError true return true",
    ],
    [
      "refuses to be resumed while it runs",
      `var c = I.concat({ [Symbol.iterator]: function () { note(thrown(function () { c.next(); })); note(thrown(function () { c.return(); })); return [4][Symbol.iterator](); } }); note(c.next().value);
var d = I.concat(from(forever, function () { note(thrown(function () { d.next(); })); note(thrown(function () { d.return(); })); return {}; })); d.next(); d.return(); note(d.next().done);`,
      "TypeError TypeError 4 TypeError TypeError true",
    ],
    [
      "nests with itself and for-of, and sees a list that grows",
      `for (var v of I.concat(g(), g())) { note(v); break; }
note(all(I.concat(I.concat([1], [2]), I.concat([3]))));
var a = [1, 2]; var c = I.concat(a, a); c.next(); a.push(3); note(all(c));`,
      "1 fin 1,2,3 2,3,1,2,3",
    ],
    [
      "is a method of %Iterator% that reads no this and answers an %Iterator%",
      `var d = Object.getOwnPropertyDescriptor(I, "concat"); note([d.writable, d.enumerable, d.configurable].join()); note(I.concat.name + I.concat.length); note(I.concat() instanceof I);
var f = I.concat; note(all(f([1], [2]))); note(all(f.apply(null, [[1], [2], [3]]))); note(thrown(function () { new I.concat(); }));`,
      "true,false,true concat0 true 1,2 1,2,3 TypeError",
    ],
    [
      "answers an iterator whose eager helpers run, and close it early",
      `var plus = function (a, b) { return a + b; }; note(I.concat([1], [2]).toArray()); note(I.concat([1, 2], g()).reduce(plus)); note(I.concat(of(2, "a"), of(1, "b")).some(function (v) { return v === "a1"; }));`,
      "1,2 fin 6 ao0 an ar true",
    ],
    [
      "has a prototype whose own keys are its methods and its tag",
      `var P = Object.getPrototypeOf(I.concat()); note(Reflect.ownKeys(P).map(String)); note(Object.getPrototypeOf(P) === I.prototype); note(P[Symbol.toStringTag]);`,
      "next,return,Symbol(Symbol.toStringTag) true Iterator Helper",
    ],
    [
      "keeps its list out of reach of an accessor on Array.prototype",
      `note("s"); var c; Object.defineProperty(Array.prototype, "0", { set: function () { throw "set"; }, get: function () { throw "get"; }, configurable: true });
c = I.concat([1], [2]); note(c.next().value); note(c.next().value); delete Array.prototype[0];`,
      "s 1 2",
    ],
  ])(
    "%s",
    async (_, body, expected) => {
      const source = `${setup}${body}\nif (log.join(" ") !== ${JSON.stringify(expected)}) throw new Error(log.join(" "));`;
      expect(await runPrepared(source)).toBe("returned");
    },
    SLOW,
  );

  it.each([
    [
      "the accessors of %IteratorPrototype% answer %Iterator% and its tag",
      `function shape(o, k) {
  var d = Object.getOwnPropertyDescriptor(o, k);
  return [typeof d.value, typeof d.get, typeof d.set, d.writable, d.enumerable, d.configurable].join(":");
}
var out = [typeof I, I.name, I.length, I.prototype === IP, g().constructor === I, IP[Symbol.toStringTag], typeof I.from,
  Object.prototype.toString.call(IP), Object.prototype.toString.call(g()),
  shape(IP, "constructor"), shape(IP, Symbol.toStringTag), shape(I, "prototype"), shape(I, "from")].join();`,
    ],
    ...[
      ["a value", 'Object.defineProperty(IP, Symbol.toStringTag, { value: "Z" });'],
      ["a getter", 'Object.defineProperty(IP, Symbol.toStringTag, { get: function () { return "G"; } });'],
      ["a deletion", "delete IP[Symbol.toStringTag];"],
    ].map(([change, statement]) => [
      `Object.prototype.toString follows ${change} of %IteratorPrototype%'s tag`,
      `var t = Object.prototype.toString;
${statement}
var out = [t.call(IP), t.call(Object.create(IP)), t.call(g())].join();`,
    ]),
  ])(
    "%s",
    // Node answers in a realm of its own: some of the programs write %IteratorPrototype%.
    (_, body) =>
      agreesWithNode(
        `function* g() { yield 1; }
var IP = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));
var I = IP.constructor;
${body}`,
        true,
        preparedOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  const size = async (source: string) => (await compileAfterRpc(source, preparedOptions())).binary.length;
  it.each([
    ["an Array's concat", "[1].concat([2]);", "[1].slice(1);", 2_000],
    ["a String's concat", '"a".concat("b");', '"a".indexOf("b");', 1_000],
    [
      "a concat of a value of unknown type",
      "function f(x) { return x.concat(1); } f([1]);",
      "function f(x) { return x.slice(1); } f([1]);",
      4_000,
    ],
  ])(
    "%s brings no lazy iterator into a program that iterates a generator",
    async (_, uses, without, most) => {
      const loop = "function* g() { yield 1; } for (var x of g()) x;";
      expect((await size(`${loop}\n${uses}`)) - (await size(`${loop}\n${without}`))).toBeLessThan(most);
    },
    SLOW,
  );

  it(
    "no lazy iterator comes with an async function, whose generator frame the source cannot reach",
    async () => {
      const calling = (method: string) =>
        `(async function (x) { await x; return x.${method}(1)[0]; })(JSON.parse("[1]"));`;
      expect((await size(calling("concat"))) - (await size(calling("slice")))).toBeLessThan(4_000);
    },
    SLOW,
  );
});
