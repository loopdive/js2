// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9039 — Iterator.prototype's `includes`, `join`, `chunks` and `windows` on the Prepared path. Node has none of them:
// a program runs in node with the proposals' steps written as generators below, whose answer the Prepared program gives.
import { expect, it } from "vitest";

import { nodeOut, preparedOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

const SLOW = 600_000;
const setup = `var IP = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));
var log = [];
function note(x) { log.push(String(x)); }
function thrown(f) {
  try { f(); return "none"; } catch (e) {
    return e instanceof TypeError ? "TypeError" : e instanceof RangeError ? "RangeError" : String(e);
  }
}
function it(n, tag) {
  var i = 0;
  var o = Object.create(IP);
  o.next = function () { log.push(tag + "n"); i = i + 1; return { value: i, done: i > n }; };
  o.return = function () { log.push(tag + "r"); return {}; };
  return o;
}
function lists(iterator) { return iterator.toArray().map(function (list) { return "[" + list.join() + "]"; }).join(""); }
function* g() { try { yield 1; yield 2; yield 3; } finally { log.push("fin"); } }
`;

/** The proposals' algorithms, written for clarity: a generator's `return` before it starts does not reach its `finally`. */
const reference = `
(function () {
"use strict";
const root = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));
const helperRoot = Object.getPrototypeOf([].values().map((x) => x));
const refuse = (iterator, error) => { try { const r = iterator.return; if (r != null) r.call(iterator); } catch {} throw error; };
const close = (iterator) => { const r = iterator.return; if (r != null) requireObject(r.call(iterator)); };
const requireObject = (o) => { if (Object(o) !== o) throw new TypeError(); };
const requireCount = (o, n, least, most) => {
  if (typeof n !== "number" || (Number.isFinite(n) ? Math.trunc(n) !== n : least === 1 || n !== n)) refuse(o, new TypeError());
  if (n < least || (Number.isFinite(n) && n > most)) refuse(o, new RangeError());
};
const lazy = (o, body) => {
  const next = o.next;
  let state = "start";
  const run = body(() => { const r = next.call(o); requireObject(r); return r; });
  const end = () => ((state = "done"), { value: undefined, done: true });
  return Object.setPrototypeOf({
    next() {
      if (state === "running") throw new TypeError();
      if (state === "done") return end();
      state = "running";
      try { const r = run.next(); state = r.done ? "done" : run.last ? "last" : "open"; return r; }
      catch (e) { state = "done"; throw e; }
    },
    return() {
      if (state === "running") throw new TypeError();
      const open = state !== "done" && !body.last;
      state = "done";
      if (open) close(o);
      return { value: undefined, done: true };
    },
  }, helperRoot);
};
const buffers = (o, size, slides, partial) => {
  const body = function* (step) {
    let buffer = [];
    for (;;) {
      const r = step();
      if (r.done) { body.last = true; if (partial && buffer.length && buffer.length < size) yield buffer; return; }
      if (buffer.length === size) buffer = slides ? buffer.slice(1) : [];
      buffer.push(r.value);
      if (buffer.length === size) yield [...buffer];
    }
  };
  return lazy(o, body);
};
const define = (name, methods) => Object.defineProperty(root, name, { value: methods[name], writable: true, configurable: true });
define("chunks", { chunks(size) { requireObject(this); requireCount(this, size, 1, 2 ** 32 - 1); return buffers(this, size, false, true); } });
define("windows", { windows(size, undersized = "only-full") {
  requireObject(this); requireCount(this, size, 1, 2 ** 32 - 1);
  if (undersized !== "only-full" && undersized !== "allow-partial") refuse(this, new TypeError());
  return buffers(this, size, true, undersized === "allow-partial");
} });
define("includes", { includes(search, skipped = 0) {
  requireObject(this); requireCount(this, skipped, 0, Number.MAX_SAFE_INTEGER);
  const next = this.next;
  for (let i = 0; ; i++) {
    const r = next.call(this); requireObject(r);
    if (r.done) return false;
    const { value } = r;
    if (i >= skipped && [value].includes(search)) { close(this); return true; }
  }
} });
define("join", { join(separator) {
  requireObject(this);
  try { separator = separator === undefined ? "," : \`\${separator}\`; } catch (e) { refuse(this, e); }
  const next = this.next;
  let text = "";
  for (let i = 0; ; i++) {
    const r = next.call(this); requireObject(r);
    if (r.done) return text;
    const { value } = r;
    try { text += (i ? separator : "") + (value == null ? "" : \`\${value}\`); } catch (e) { refuse(this, e); }
  }
} });
})();
`;

const agrees = async (body: string) => {
  const program = `${setup}${body}\nvar out = log.join(" ");`;
  const undo = `finally { for (const name of ["chunks", "windows", "includes", "join"]) delete Object.getPrototypeOf(Object.getPrototypeOf([].values()))[name]; }`;
  const expected = nodeOut(`${reference}\ntry { ${program} } ${undo}`);
  const asserting = (answer: string) => `${program}\nif (out !== ${JSON.stringify(answer)}) throw new Error(out);`;
  expect(await runPrepared(asserting(expected), preparedOptions())).toBe("returned");
  expect(await runPrepared(asserting(`${expected}!`), preparedOptions())).toBe("threw");
};

it.each([
  [
    "chunks yields arrays of its size and a shorter last one, after which it is completed",
    `note(lists(it(5, "a").chunks(2))); note(lists(it(4, "b").chunks(2))); note(lists(it(2, "c").chunks(5))); note(lists(it(0, "d").chunks(1)));
var c = it(3, "e").chunks(2); note(c.next().value); var last = c.next(); note(last.value + "|" + last.done); note(c.return().done); note(c.next().done);`,
  ],
  [
    "windows slides by one and yields a short one only where it is allowed",
    `note(lists(it(4, "a").windows(3))); note(lists(it(3, "b").windows(1))); note(lists(it(2, "c").windows(3)));
note(lists(it(2, "d").windows(3, "allow-partial"))); note(lists(it(3, "e").windows(3, "allow-partial"))); note(lists(it(0, "f").windows(2, "allow-partial")));
note(lists(it(3, "g").windows(2, "only-full"))); note(lists(it(3, "h").windows(2, undefined)));`,
  ],
  [
    "each array is the program's own",
    `var w = it(4, "a").windows(2); var first = w.next().value; first[1] = 9; first.push(8); note(w.next().value.join()); note(first.join());
var c = it(4, "b").chunks(2); var one = c.next().value; one.length = 0; note(c.next().value.join());`,
  ],
  [
    "chunks and windows close the iterator below and refuse to run twice",
    `var c = it(3, "a").chunks(1); c.next(); note(c.return().done); c.return(); note(c.next().done); it(3, "b").windows(2).return();
for (var x of g().chunks(2)) { note(x); break; }
var self = Object.create(IP); self.next = function () { return again.next(); }; var again = self.chunks(2); note(thrown(function () { again.next(); })); note(again.next().done);
note(it(9, "z").windows(2).map(function (pair) { return pair[0] * pair[1]; }).take(2).toArray().join());`,
  ],
  [
    "the sizes are checked without a conversion, then the word, before next is read",
    `[undefined, null, "1", true, {}, [1], 1n, Symbol("s"), NaN, 0.5, Infinity, -Infinity, 0, -0, -1, Math.pow(2, 32), Math.pow(2, 32) - 1].forEach(function (size) {
  note(thrown(function () { it(1, "c").chunks(size); })); note(thrown(function () { it(1, "w").windows(size); }));
});
["", "ONLY-FULL", null, 1, {}, ["only-full"], new String("only-full")].forEach(function (word) { note(thrown(function () { it(1, "u").windows(2, word); })); });
var o = { get next() { log.push("read"); }, get return() { log.push("get"); throw 5; } };
note(thrown(function () { IP.chunks.call(o, 0); })); note(thrown(function () { IP.windows.call(o, 0, "x"); })); IP.windows.call(o, 1);
note(thrown(function () { IP.chunks.call(1, 1); })); note(thrown(function () { IP.windows.call(undefined, 1); }));`,
  ],
  [
    "includes compares by SameValueZero, closes at a match and skips values",
    `note(it(3, "a").includes(2)); note(it(2, "b").includes(5)); note(it(3, "c").includes(1, 1)); note(it(3, "d").includes(2, 1)); note(it(2, "e").includes(1, Infinity));
note([NaN].values().includes(NaN)); note([0].values().includes(-0)); note([-0].values().includes(0)); note([1n].values().includes(1n)); note([1n].values().includes(1));
note([[]].values().includes([])); note(["ab"].values().includes("a" + "b")); note([,].values().includes(undefined)); note([undefined].values().includes()); note([null].values().includes(undefined));
[null, "1", true, {}, 1n, NaN, 0.5, -1, -Infinity, Math.pow(2, 53), 0, -0, undefined].forEach(function (skipped) { note(thrown(function () { note(it(1, "s").includes(1, skipped)); })); });
note(g().includes(2)); note(thrown(function () { IP.includes.call("a", "a"); }));
var bad = it(3, "x"); bad.return = function () { return 1; }; note(thrown(function () { bad.includes(1); }));
var late = { next: function () { return { done: false, get value() { throw 6; } }; } }; note(thrown(function () { IP.includes.call(late, 4, 1); }));`,
  ],
  [
    "join converts the separator first and nothing twice",
    `note(it(3, "a").join()); note(it(3, "b").join("-")); note(it(2, "c").join(null)); note(it(0, "d").join("x") === ""); note([null, undefined, 1, [2, [3]], "", true].values().join("/"));
var sep = { toString: function () { log.push("sep"); return "+"; } }; note(it(2, "e").join(sep));
note(thrown(function () { it(2, "f").join({ toString: function () { throw 4; } }); })); note(thrown(function () { it(2, "g").join(Symbol()); }));
var o = it(9, "h"); o.next = function () { return { value: Symbol(), done: false }; }; note(thrown(function () { o.join(); }));
note(thrown(function () { IP.join.call({ next: function () { return 1; } }); })); note(thrown(function () { IP.join.call(3); })); note(g().join(""));`,
  ],
  [
    "an untyped receiver is an array, a string or an iterator",
    `function both(o) { return o.includes(2) + ":" + o.includes("2"); } function text(o) { return o.join("."); }
note(both([1, 2])); note(both("123")); note(both(g())); note(text([1, 2])); note(text(g())); note(text(g().map(function (x) { return x * 2; })));`,
  ],
  [
    "the methods are properties like the others",
    `["includes", "join", "chunks", "windows"].forEach(function (name) {
  var d = Object.getOwnPropertyDescriptor(IP, name);
  note([name, typeof d.value, d.writable, d.enumerable, d.configurable, "prototype" in d.value, thrown(function () { new d.value(); })].join());
});
["chunks", "windows"].forEach(function (name) { var h = it(1, "p")[name](1); note(Object.prototype.toString.call(h) + (Object.getPrototypeOf(h) === Object.getPrototypeOf(it(1, "q").take(1)))); });`,
  ],
])("%s", async (_, body) => agrees(body), SLOW);

it(
  "names and lengths",
  async () => {
    const source = `${setup}["includes", "join", "chunks", "windows"].forEach(function (name) { note(IP[name].name + IP[name].length); });
if (log.join() !== "includes1,join1,chunks1,windows1") throw new Error(log.join());`;
    expect(await runPrepared(source)).toBe("returned");
  },
  SLOW,
);
