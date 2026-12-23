// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8401 — on the Prepared path `for await` and an async generator's `yield*` run the async iteration protocol, and a sync
// iterator behind %AsyncFromSyncIteratorPrototype%. Each program prints as node does, lines numbered by microtask.
import { afterEach, expect, it, vi } from "vitest";
import { refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { TICKS, preparedLines, printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const agrees = (what: string, program: string) => it(what, async () => printsAsNode(TICKS + program), SLOW);

// `iterator(kind, methods)`: an iterable of three steps whose iterator logs its calls and has the named methods.
const ITERATOR = `function say(s) { print(tick + " " + s); }
function iterator(kind, answers, step) {
  var n = 0, it = {}, iterable = {};
  it.next = function (v) { say("next " + arguments.length + " " + v); n++; return step(n); };
  if (answers.return) it.return = function (v) { say("return " + arguments.length + " " + v); return answers.return(v); };
  if (answers.throw) it.throw = function (e) { say("throw " + e); return answers.throw(e); };
  iterable[Symbol[kind]] = function () { say("open " + kind); return it; };
  return iterable;
}
function counting(n) { return { value: n, done: n > 2 }; }
`;

agrees(
  "`for await` over an async generator: to the end, `break`, `return`, a throw, `continue` of an outer loop",
  `async function* src() { try { yield 1; yield 2; yield 3; } finally { print(tick + " finally"); } }
var all = async function () { for await (const x of src()) print(tick + " all " + x); return "end"; };
var broken = async function () { for await (const x of src()) if (x === 2) break; return "broken"; };
var returned = async function () { for await (const x of src()) return "r" + x; };
var thrown = async function () { for await (const x of src()) throw "t" + x; };
var outer = async function () { var s = ""; o: for (var i = 0; i < 2; i++) for await (var x of src()) { s += x; if (x === 2) continue o; } return s; };
on("all", all()); on("broken", broken()); on("returned", returned()); on("thrown", thrown()); on("outer", outer());
ticks(60);`,
);

agrees(
  "`for await` over a sync iterable awaits each value and closes the iterator of a rejected one",
  `${ITERATOR}
var sum = async function (xs) { var s = ""; for await (var x of xs) s += x; return s; };
on("array", sum([Promise.resolve(1), 2])); on("empty", sum([])); 
on("string", (async function () { var s = ""; for await (var c of "ab") s += c; return s; })());
on("sync", sum(iterator("iterator", { return: function () { return {}; } }, counting)));
on("reject", sum(iterator("iterator", { return: function () { return {}; } }, function () {
  return { value: Promise.reject("no"), done: false }; })));
on("step", sum(iterator("iterator", {}, function () { throw "bad step"; })));
ticks(40);`,
);

// V8 departs from the specification here, so each row pins the lines of the step it names. V8 closes the sync iterator in
// the first four, and calls `next` with the reason in the last two.
const LOOP = `${ITERATOR}
var run = async function (xs) { for await (var x of xs) print("no"); };
function next(answer) { on("loop", run(iterator("iterator", { return: function () { return {}; } }, answer))); ticks(9); }
`;
const DELEGATE = `${ITERATOR}
async function* g(xs) { yield* xs; }
function returnRejected(kind, answers) {
  var i = g(iterator(kind, answers, counting)); i.next(); on("star", i.return(Promise.reject("no"))); ticks(12); }
`;
const NEXT_THREW =
  "§27.1.5.2.1: Let result be Completion(IteratorNext(syncIteratorRecord)). IfAbruptRejectPromise(result, promiseCapability).";
const AWAITED_THREW =
  "§27.9.3.7: Let awaited be Completion(Await(resumptionValue.[[Value]])). If awaited is a throw completion, return ? awaited.";
const loopThrows = (error: string) => ["0 open iterator", "0 next 0 undefined", `1 loop threw ${error}`];
for (const [what, step, program, lines] of [
  ["a sync `next` that throws", NEXT_THREW, `${LOOP}next(function () { throw "bad step"; });`, loopThrows("bad step")],
  [
    "a sync `next` that answers no object",
    NEXT_THREW,
    `${LOOP}next(function () { return 1; });`,
    loopThrows("TypeError"),
  ],
  [
    "a throwing `done` getter",
    "§27.1.5.4: Let done be Completion(IteratorComplete(result)). IfAbruptRejectPromise(done, promiseCapability).",
    `${LOOP}next(function () { return { get done() { throw "done"; } }; });`,
    loopThrows("done"),
  ],
  [
    "a throwing `value` getter",
    "§27.1.5.4: Let value be Completion(IteratorValue(result)). IfAbruptRejectPromise(value, promiseCapability).",
    `${LOOP}next(function () { return { done: false, get value() { throw "value"; } }; });`,
    loopThrows("value"),
  ],
  [
    "`return` of a rejected promise at a `yield*`, which throws into the iterator",
    AWAITED_THREW,
    `${DELEGATE}returnRejected("asyncIterator", { throw: function (e) { return { value: "t" + e, done: false }; } });`,
    ["0 open asyncIterator", "0 next 1 undefined", "1 throw no", "3 star tno:false"],
  ],
  [
    "`return` of a rejected promise at a `yield*` over an iterator without `throw`, which closes it",
    AWAITED_THREW,
    `${DELEGATE}returnRejected("iterator", { return: function () { return {}; } });`,
    ["0 open iterator", "0 next 1 undefined", "2 return 0 undefined", "4 star threw TypeError"],
  ],
] as const)
  it(`${what} (${step})`, async () => expect(await preparedLines(TICKS + program)).toEqual(lines), SLOW);

agrees(
  "`for await` closes: without `return`, with a rejected or non-object answer, and a throw of the body wins",
  `${ITERATOR}
var stop = async function (xs) { for await (var x of xs) break; return "stopped"; };
var fail = async function (xs) { for await (var x of xs) throw "body"; };
var step = function (n) { return Promise.resolve(counting(n)); };
var closing = function (answer) { return iterator("asyncIterator", { return: answer }, step); };
on("none", stop(closing())); on("object", stop(closing(function () { return { done: true }; })));
on("number", stop(closing(function () { return 1; }))); on("rejected", stop(closing(function () { return Promise.reject("r"); })));
on("throws", stop(closing(function () { throw "t"; }))); on("body", fail(closing(function () { throw "t"; })));
on("body number", fail(closing(function () { return 1; })));
on("sync none", stop(iterator("iterator", {}, counting)));
on("sync number", stop(iterator("iterator", { return: function () { return 1; } }, counting)));
ticks(40);`,
);

agrees(
  "`for await` refuses what is no iterator, and reads no `value` of the last result",
  `var run = async function (xs) { var s = ""; for await (var x of xs) s += x; return s; };
var bad = {}; bad[Symbol.asyncIterator] = function () { return 1; };
var last = {}; last[Symbol.asyncIterator] = function () { return { next: function () {
  return { done: true, get value() { print("read"); return 1; } }; } }; };
var flat = {}; flat[Symbol.asyncIterator] = function () { return { next: function () { return 1; } }; };
on("undefined", run(undefined)); on("object", run({})); on("bad", run(bad)); on("last", run(last)); on("flat", run(flat));
ticks(20);`,
);

agrees(
  "`for await` heads: declarations, patterns with defaults, assignment targets, in functions and generators",
  `var a = async function () { var o = {}, s = ""; for await (o.p of [1, 2]) s += o.p; for await (const [x, y = 9] of [[1], [2, 3]]) s += x + "" + y;
  for await (let { z = 5 } of [{}]) s += z; var f = []; for await (let c of [7, 8]) f[f.length] = function () { return c; }; return s + f[0]() + f[1](); };
async function* g(xs) { for await (var x of xs) yield x * 2; }
class C { async m(xs) { var s = 0; for await (var x of xs) s += x; return s; } async *n(xs) { for await (var x of xs) yield x; } }
on("a", a()); var i = g([1, 2]); on("g1", i.next()); on("ret", i.return("r")); on("g2", i.next());
on("m", new C().m([1, 2])); on("n", new C().n(g([4])).next()); ticks(40);`,
);

agrees(
  "`yield*` over an async generator passes `next`, `throw` and `return` on and gives its return value",
  `async function* inner() { try { var r = yield 1; print(tick + " got " + r); yield 2; } catch (e) { yield "caught " + e; } finally { print(tick + " finally"); } return "R"; }
async function* g() { var r = yield* inner(); print(tick + " r " + r); yield* [Promise.resolve(5), 6]; return "end"; }
var i = g(); on("1", i.next("x")); on("2", i.next("y")); on("t", i.throw("T")); on("3", i.next()); on("4", i.next()); on("5", i.next()); on("6", i.next());
var j = g(); on("j1", j.next()); on("jr", j.return(Promise.resolve("Q"))); on("j2", j.next()); ticks(80);`,
);

agrees(
  "`yield*` yields the inner value without another await, and reads the last `value`",
  `${ITERATOR}
var step = function (n) { return { value: Promise.resolve("p" + n), done: n > 1 }; };
async function* g() { var v = yield* iterator("asyncIterator", {}, step); print(tick + " promise " + (typeof v.then)); }
var i = g(); i.next().then(function (r) { print(tick + " " + (typeof r.value) + r.done); }); on("end", i.next()); ticks(30);`,
);

for (const kind of ["asyncIterator", "iterator"])
  agrees(
    `\`yield*\` over ${kind}: missing and present \`throw\` and \`return\`, and non-object answers`,
    `${ITERATOR}
async function* g(xs) { try { return yield* xs; } catch (e) { return "caught " + (e && e.name ? e.name : e); } }
function run(name, answers, method) {
  var i = g(iterator("${kind}", answers, counting)); on(name + " 1", i.next("a")); on(name + " 2", i[method]("v")); }
var done = function (v) { return { value: "d" + v, done: true }; }, open = function (v) { return { value: "o" + v, done: false }; };
var one = function () { return 1; }, boom = function () { throw "boom"; };
run("no throw", {}, "throw"); run("no throw, closes", { return: done }, "throw"); run("no throw, bad close", { return: one }, "throw");
run("throw", { throw: open }, "throw"); run("throw done", { throw: done }, "throw"); run("throw 1", { throw: one }, "throw");
run("no return", {}, "return"); run("return", { return: done }, "return"); run("return open", { return: open }, "return");
run("return 1", { return: one }, "return"); run("return boom", { return: boom }, "return"); ticks(60);`,
  );

agrees(
  "an array pattern takes an awaited value",
  `var f = async function (z) { var [a, b = 3] = await z; await null; return a + b; }; on("f", f(Promise.resolve([4]))); on("g", f([1, 2])); ticks(9);`,
);

// Async function declarations as values are #8330.
it(
  "keeps an async function declaration with a `for await` refused",
  async () =>
    expect(await refusal("async function f(p) { for await (var x of p) x; } f([]);", runnerOptions())).toContain(
      "complete synchronous numeric or Boolean function declarations are required",
    ),
  SLOW,
);
