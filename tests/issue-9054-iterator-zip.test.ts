// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9054 — `Iterator.zip` and `Iterator.zipKeyed` on the Prepared path. Node has neither: a program runs in node with the
// steps of the joint iteration proposal written below, whose answer the Prepared program gives.
import { expect, it } from "vitest";

import { nodeOut, preparedOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

const SLOW = 600_000;
const setup = `var log = [];
function note(x) { log.push(String(x)); }
function thrown(f) { try { f(); return "none"; } catch (e) { return e instanceof TypeError ? "TypeError" : String(e); } }
function it(n, tag, fails) {
  var i = 0;
  return {
    next: function () { log.push(tag + "n"); i = i + 1; if (fails === i) throw tag + "!"; return { value: tag + i, done: i > n }; },
    return: function () { log.push(tag + "r"); if (fails === "return") throw tag + "?"; return {}; }
  };
}
function lists(iterator) { note(iterator.toArray().map(function (list) { return "[" + list.join() + "]"; }).join("")); }
function pairs(o) { return Reflect.ownKeys(o).map(function (k) { return String(k) + "=" + o[k]; }).join(); }
function* g(tag) { try { yield tag + 1; yield tag + 2; } finally { log.push(tag + "fin"); } }
`;

const reference = `
(function () {
"use strict";
const helperRoot = Object.getPrototypeOf([].values().map((x) => x));
const requireObject = (o) => { if (Object(o) !== o) throw new TypeError(); return o; };
const step = ({ iterator, next }) => { const r = requireObject(next.call(iterator)); return r.done ? undefined : { value: r.value }; };
const isDone = ({ iterator, next }) => !!requireObject(next.call(iterator)).done;
const close = ({ iterator }) => { const r = iterator.return; if (r != null) requireObject(r.call(iterator)); };
/** IteratorCloseAll: the first error wins. */
const closeAll = (open, error) => {
  for (const record of [...open].reverse()) try { close(record); } catch (e) { error ??= { e }; }
  if (error) throw error.e;
};
const guarded = (open, run) => { try { return run(); } catch (e) { closeAll(open, { e }); } };
const record = (iterator) => ({ iterator, next: iterator.next });
const open = (o) => { const m = o[Symbol.iterator]; if (typeof m !== "function") throw new TypeError(); return record(requireObject(m.call(o))); };
const flattenable = (o) => { requireObject(o); const m = o[Symbol.iterator]; return m == null ? record(o) : record(requireObject(m.call(o))); };
const zip = (records, mode, padding, finish) => {
  const still = new Set(records);
  let state = "start";
  const run = () => {
    if (records.length === 0) return undefined;
    const results = [];
    for (const [i, item] of records.entries()) {
      if (mode === "longest" && !still.has(item)) { results.push(padding[i]); continue; }
      let r;
      try { r = step(item); } catch (e) { still.delete(item); closeAll(still, { e }); }
      if (r) { results.push(r.value); continue; }
      still.delete(item);
      if (mode === "shortest") return closeAll(still);
      if (mode === "longest") { if (still.size === 0) return undefined; results.push(padding[i]); continue; }
      if (i !== 0) closeAll(still, { e: new TypeError() });
      for (const other of records.slice(1)) {
        let done;
        try { done = isDone(other); } catch (e) { still.delete(other); closeAll(still, { e }); }
        if (!done) closeAll(still, { e: new TypeError() });
        still.delete(other);
      }
      return undefined;
    }
    return { value: finish(results), done: false };
  };
  const end = { value: undefined, done: true };
  return Object.setPrototypeOf({
    next() {
      if (state === "running") throw new TypeError();
      if (state === "done") return { ...end };
      state = "running";
      try { const r = run(); state = r ? "open" : "done"; return r ?? { ...end }; } catch (e) { state = "done"; throw e; }
    },
    return() {
      if (state === "running") throw new TypeError();
      if (state !== "done") { state = state === "start" ? "done" : "running"; try { closeAll(still); } finally { state = "done"; } }
      return { ...end };
    },
  }, helperRoot);
};
const optionsOf = (given) => {
  const options = given === undefined ? {} : requireObject(given);
  let mode = options.mode;
  if (mode === undefined) mode = "shortest";
  if (!["shortest", "longest", "strict"].includes(mode)) throw new TypeError();
  const padding = mode === "longest" ? options.padding : undefined;
  if (padding !== undefined) requireObject(padding);
  return { mode, padding };
};
const define = (name, value) => Object.defineProperty(Iterator, name, { value, writable: true, configurable: true });
define("zip", { zip(iterables, options = undefined) {
  requireObject(iterables);
  const { mode, padding } = optionsOf(options);
  const records = [], pads = [];
  const input = open(iterables);
  for (;;) {
    const r = guarded(records, () => step(input));
    if (!r) break;
    guarded([input, ...records], () => records.push(flattenable(r.value)));
  }
  if (padding !== undefined) guarded(records, () => {
    const from = open(padding);
    let using = true;
    for (const _ of records) { const r = using ? step(from) : undefined; using = !!r; pads.push(r?.value); }
    if (using) close(from);
  });
  return zip(records, mode, pads, (values) => values);
} }.zip);
define("zipKeyed", { zipKeyed(iterables, options = undefined) {
  requireObject(iterables);
  const { mode, padding } = optionsOf(options);
  const records = [], keys = [];
  for (const key of Reflect.ownKeys(iterables)) guarded(records, () => {
    if (!Reflect.getOwnPropertyDescriptor(iterables, key)?.enumerable) return;
    const value = iterables[key];
    if (value === undefined) return;
    keys.push(key);
    records.push(flattenable(value));
  });
  const pads = padding === undefined ? [] : guarded(records, () => keys.map((key) => padding[key]));
  return zip(records, mode, pads, (values) => {
    const o = Object.create(null);
    values.forEach((value, i) => (o[keys[i]] = value));
    return o;
  });
} }.zipKeyed);
})();
`;

const agrees = async (body: string) => {
  const program = `${setup}${body}\nvar out = log.join(" ");`;
  const undo = "finally { delete Iterator.zip; delete Iterator.zipKeyed; }";
  const expected = nodeOut(`${reference}\ntry { ${program} } ${undo}`);
  const asserting = (answer: string) => `${program}\nif (out !== ${JSON.stringify(answer)}) throw new Error(out);`;
  expect(await runPrepared(asserting(expected), preparedOptions())).toBe("returned");
  expect(await runPrepared(asserting(`${expected}!`), preparedOptions())).toBe("threw");
};

it.each([
  [
    "zip stops at the shortest iterator and closes the others from the last",
    `lists(Iterator.zip([it(3, "a"), it(1, "b"), it(3, "c")])); lists(Iterator.zip([it(1, "d"), it(2, "e")], { mode: "shortest" }));
lists(Iterator.zip([])); lists(Iterator.zip([], { mode: "longest" })); lists(Iterator.zip([], { mode: "strict" })); lists(Iterator.zip([[1, 2], new Set([3, 4]), g("g")]));
lists(Iterator.zip([it(1, "f")], {})); lists(Iterator.zip(new Set([it(1, "h")]), undefined));`,
  ],
  [
    "zip pads the shorter iterators to the longest",
    `lists(Iterator.zip([it(1, "a"), it(3, "b"), it(0, "c")], { mode: "longest" })); lists(Iterator.zip([it(1, "d"), it(2, "e")], { mode: "longest", padding: ["p"] }));
lists(Iterator.zip([it(0, "f"), it(1, "g")], { mode: "longest", padding: ["p", "q", "r"] })); lists(Iterator.zip([[1], [2, 3]], { mode: "longest", padding: { [Symbol.iterator]: function () { return it(9, "p"); } } }));
lists(Iterator.zip([[], [2, 3]], { mode: "longest", padding: { [Symbol.iterator]: function () { return it(1, "q"); } } }));`,
  ],
  [
    "strict iterators end together or throw",
    `lists(Iterator.zip([it(2, "a"), it(2, "b")], { mode: "strict" }));
[[1, 2, 2], [2, 1, 2], [2, 2, 1], [1, 1, 2]].forEach(function (n) { note(thrown(function () { lists(Iterator.zip([it(n[0], "a"), it(n[1], "b"), it(n[2], "c")], { mode: "strict" })); })); });
note(thrown(function () { lists(Iterator.zip([it(1, "a"), it(1, "b", 2), it(1, "c")], { mode: "strict" })); }));`,
  ],
  [
    "zipKeyed makes objects without a prototype under the keys of its iterables",
    `var s = Symbol("s"); var o = { b: it(2, "b"), a: [7, 8], none: undefined }; o[s] = [5, 6]; o[1] = [3, 4];
Object.defineProperty(o, "hidden", { value: 1, enumerable: false }); var z = Iterator.zipKeyed(o); var first = z.next().value;
note(pairs(first)); note(Object.getPrototypeOf(first)); var d = Object.getOwnPropertyDescriptor(first, "a"); note([d.writable, d.enumerable, d.configurable].join()); note(pairs(z.next().value)); note(z.next().done);
note(Iterator.zipKeyed({ a: [1], b: [1, 2] }, { mode: "longest", padding: { get a() { log.push("pad"); return "p"; } } }).toArray().map(pairs).join(";"));
note(Iterator.zipKeyed({ a: [], b: [1] }, { mode: "longest" }).toArray().map(pairs).join(";")); note(thrown(function () { Iterator.zipKeyed({ a: [1], b: [] }, { mode: "strict" }).next(); }));
note(Iterator.zipKeyed([[1], [2]]).toArray().map(pairs).join(";")); note(Iterator.zipKeyed({}).next().done);`,
  ],
  [
    "the options are read in order and not converted",
    `[null, 1, "", "x", Symbol(), true].forEach(function (options) { note(thrown(function () { Iterator.zip([], options); })); note(thrown(function () { Iterator.zipKeyed({}, options); })); });
["", "SHORTEST", null, 0, ["strict"], new String("strict"), { toString: function () { log.push("no"); return "strict"; } }].forEach(function (mode) { note(thrown(function () { Iterator.zip([], { mode: mode }); })); });
[null, 1, "ab", false].forEach(function (padding) { note(thrown(function () { Iterator.zip([], { mode: "longest", padding: padding }); })); note(thrown(function () { Iterator.zip([], { mode: "strict", padding: padding }); })); });
var o = { get mode() { log.push("mode"); return "longest"; }, get padding() { log.push("padding"); return []; } };
var iterables = { get [Symbol.iterator]() { log.push("open"); return function () { return it(0, "i"); }; } };
Iterator.zip(iterables, o); [undefined, null, 1, "ab", Symbol()].forEach(function (x) { note(thrown(function () { Iterator.zip(x, o); })); note(thrown(function () { Iterator.zipKeyed(x, o); })); });
note(thrown(function () { Iterator.zip({}); }));`,
  ],
  [
    "what fails while the iterators open closes those before it",
    `note(thrown(function () { Iterator.zip({ [Symbol.iterator]: function () { var i = 0; return { next: function () { i++; return { value: i < 3 ? it(1, "x" + i) : 5, done: false }; }, return: function () { log.push("input"); return {}; } }; } }); }));
note(thrown(function () { Iterator.zip({ [Symbol.iterator]: function () { var i = 0; return { next: function () { i++; if (i > 2) throw "step"; return { value: it(1, "y" + i), done: false }; }, return: function () { log.push("input"); return {}; } }; } }); }));
note(thrown(function () { Iterator.zip([it(1, "a", "return"), it(1, "b"), "text"]); })); note(thrown(function () { Iterator.zipKeyed({ a: it(1, "a"), b: it(1, "b"), get c() { throw "get"; } }); }));
note(thrown(function () { Iterator.zip([it(1, "a"), it(1, "b")], { mode: "longest", padding: {} }); }));
note(thrown(function () { Iterator.zip([it(1, "a"), it(1, "b")], { mode: "longest", padding: { [Symbol.iterator]: function () { return it(5, "p", 2); } } }); }));
note(thrown(function () { Iterator.zip([it(1, "a"), it(1, "b")], { mode: "longest", padding: { [Symbol.iterator]: function () { return it(5, "p", "return"); } } }); }));
note(thrown(function () { Iterator.zipKeyed({ a: it(1, "a"), b: it(1, "b") }, { mode: "longest", padding: { get b() { throw "pad"; } } }); }));`,
  ],
  [
    "what a step or a close throws closes the rest, and the first error is thrown",
    `["shortest", "longest", "strict"].forEach(function (mode) {
  note(thrown(function () { lists(Iterator.zip([it(3, "a"), it(3, "b", 2), it(3, "c", "return")], { mode: mode })); }));
  note(thrown(function () { lists(Iterator.zip([it(3, "a", "return"), it(1, "b"), it(3, "c", "return")], { mode: mode })); }));
});
var bad = it(3, "a"); bad.return = function () { log.push("bad"); return 1; }; note(thrown(function () { Iterator.zip([bad, it(0, "b")]).next(); }));
var z = Iterator.zip([it(3, "a", "return"), it(3, "b", "return"), it(3, "c")]); z.next(); note(thrown(function () { z.return(); })); note(z.next().done); note(z.return().done);`,
  ],
  [
    "return closes from the last, before and after the first step, and a running helper refuses",
    `var z = Iterator.zip([it(3, "a"), it(3, "b")]); note(z.return().done); note(z.next().done); z.return(); z = Iterator.zipKeyed({ a: it(3, "a"), b: it(1, "b") }, { mode: "longest" }); z.next(); z.next(); z.return(); z.return();
for (var x of Iterator.zip([g("g"), g("h")])) { note(x); break; }
var self = { next: function () { return again.next(); }, return: function () { log.push("back"); note(thrown(function () { again.return(); })); return {}; } };
var again = Iterator.zip([it(3, "a"), self]); note(thrown(function () { again.next(); })); note(again.next().done);
again = Iterator.zip([self]); again.return(); self.next = function () { return { value: 1, done: false }; }; again = Iterator.zip([self]); again.next(); again.return();`,
  ],
  [
    "each answer is the program's own, and zipped iterators are iterator helpers",
    `var z = Iterator.zip([[1, 2], [3, 4]], { mode: "longest", padding: [0, 0] }); var first = z.next().value; first.length = 0; note(z.next().value.join());
note(Object.prototype.toString.call(z)); note(Object.getPrototypeOf(z) === Object.getPrototypeOf([].values().map(String))); note(z[Symbol.iterator]() === z);
lists(Iterator.zip([[1, 2, 3], [4, 5, 6]]).filter(function (p) { return p[0] !== 2; }).take(5)); lists(Iterator.zip([Iterator.zip([[1], [2]]), [3].values().map(String)]));
lists([[1], [2]].values().flatMap(function (a) { return Iterator.zip([a, [3]]); }));`,
  ],
  [
    "proxies are zipped, read and closed by their traps",
    `function seen(o, tag) { return new Proxy(o, { get: function (t, k) { log.push(tag + "." + String(k)); return Reflect.get(t, k); } }); }
lists(Iterator.zip([new Proxy([1, 2], {}), [3, 4]])); lists(Iterator.zip([seen(it(2, "a"), "p"), it(1, "b")])); lists(Iterator.zip(new Proxy([[1], [2]], {})));
lists(Iterator.zip([seen({ [Symbol.iterator]: function () { return it(1, "z"); } }, "q")]));
var o = new Proxy({ a: seen([1], "r"), b: [2] }, { ownKeys: function (t) { log.push("keys"); return Reflect.ownKeys(t); }, getOwnPropertyDescriptor: function (t, k) { log.push("own " + String(k)); return Reflect.getOwnPropertyDescriptor(t, k); } });
note(Iterator.zipKeyed(o, seen({ mode: "strict" }, "options")).toArray().map(pairs).join(";"));`,
  ],
  [
    "a getter of a step or of return that throws closes the rest",
    `["done", "value"].forEach(function (name) { ["shortest", "longest", "strict"].forEach(function (mode) {
  var bad = it(3, "b"); Object.defineProperty(bad, "next", { value: function () { return Object.defineProperty({ done: false }, name, { get: function () { throw name; } }); } });
  var z = Iterator.zip([it(3, "a"), bad, it(3, "c")], { mode: mode }); note(thrown(function () { z.next(); })); note(z.next().done);
}); });
var late = it(3, "b"); Object.defineProperty(late, "return", { get: function () { log.push("get"); throw "return"; } });
note(thrown(function () { Iterator.zip([it(3, "a"), late, it(0, "c")]).next(); })); note(thrown(function () { Iterator.zip([it(3, "a"), late]).return(); }));`,
  ],
  [
    "the statics are properties like the others",
    `["zip", "zipKeyed"].forEach(function (name) { var d = Object.getOwnPropertyDescriptor(Iterator, name);
  note([d.value.name, d.value.length, d.writable, d.enumerable, d.configurable, "prototype" in d.value, thrown(function () { new d.value([]); })].join()); });
var zip = Iterator.zip; lists(zip([[1], [2]]));`,
  ],
])("%s", async (_, body) => agrees(body), SLOW);
