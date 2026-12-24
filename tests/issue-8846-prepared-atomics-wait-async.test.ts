// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8846) Atomics.waitAsync (§25.4.14) and Atomics.pause on the Prepared path. What they answer at once is compared
// with node. How a waiter ends is compared with the printed lines: node resolves a notified promise in a task of its
// own, where the specification's NotifyWaiter resolves it inside `notify`.
import { afterEach, describe, expect, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  printedWithoutAborts,
  runnerOptions,
  yieldToRpc,
} from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

const SLOW = 300_000;
const PRELUDE = `
var out = "";
function note(name, fn) {
  try { out += name + "=" + String(fn()) + ";"; }
  catch (e) { out += name + "!" + e.name + ";"; }
}
`;
const agrees = (body: string) => agreesWithNode(PRELUDE + body, true, runnerOptions());

const WAITERS = `
var view = new Int32Array(new SharedArrayBuffer(32));
var wait = function (name, on, index, timeout) {
  Atomics.waitAsync(on, index, 0, timeout).value.then(function (outcome) { console.log(name + " " + outcome); });
};
`;
const prints = async (body: string, lines: readonly string[]) =>
  expect(await printedWithoutAborts(WAITERS + body, runnerOptions())).toEqual(lines);

describe("#8846 Atomics.waitAsync on the Prepared path", { timeout: SLOW }, () => {
  it("answers at once as node does", () =>
    agrees(`
var view = new Int32Array(new SharedArrayBuffer(8));
view[1] = 42;
var shown = function (r) {
  return [Object.keys(r), r.async, r.value instanceof Promise ? "promise" : r.value, Object.getPrototypeOf(r) === Object.prototype].join();
};
var args = [[1, 41, 10], [1, 41], [1, 42, 0], [1, 42, -5], [1, 42, null], [1, 42, false], [1, 42 + 4294967296, "0"],
  [1, 42, 1], [1, 42], [1, 42, undefined], [1, 42, NaN], [1, 42, true], [0], ["1", "42", 0.5], [0, 0, -Infinity]];
args.forEach(function (a, i) { note(i, function () { return shown(Atomics.waitAsync(view, a[0], a[1], a[2])); }); });
note("detached", function () { var f = Atomics.waitAsync; return shown(f(view, 1, 42, 5)); });
note("descriptor", function () {
  var d = Object.getOwnPropertyDescriptor(Atomics.waitAsync(view, 1, 0), "async");
  return [d.writable, d.enumerable, d.configurable, Atomics.waitAsync.name, Atomics.waitAsync.length].join();
});
`));

  it("orders its checks and conversions as node does", () =>
    agrees(`
var log = "";
var says = function (name, value) { return { valueOf: function () { log += name; return value; } }; };
var poison = { valueOf: function () { throw new RangeError(); } };
var view = new Int32Array(new SharedArrayBuffer(8));
[undefined, 1, {}, new ArrayBuffer(8), new DataView(new ArrayBuffer(8)), new Float64Array(2), new Int16Array(4),
  new Uint32Array(new SharedArrayBuffer(8)), new Int32Array(2)].forEach(function (value, i) {
  note("bad" + i, function () { return Atomics.waitAsync(value, says("i", 0), says("v", 0), says("t", 0)); });
});
[2, -1, Infinity, says("j", 2)].forEach(function (index, i) {
  note("index" + i, function () { return Atomics.waitAsync(view, index, says("v", 0), says("t", 0)); });
});
note("order", function () { return Atomics.waitAsync(view, says("k", "1"), says("l", 1), says("m", 0)).value; });
note("symbol index", function () { return Atomics.waitAsync(view, Symbol(), 0, 0); });
note("symbol value", function () { return Atomics.waitAsync(view, 0, Symbol(), 0); });
note("symbol timeout", function () { return Atomics.waitAsync(view, 0, 0, Symbol()); });
note("poisoned timeout", function () { return Atomics.waitAsync(view, 0, 1, poison); });
note("new", function () { return new Atomics.waitAsync(view, 0, 0); });
out += log;
`));

  it("counts the waiters it wakes, by buffer and byte position", () =>
    agrees(`
var buffer = new SharedArrayBuffer(16);
var view = new Int32Array(buffer), tail = new Int32Array(buffer, 8), other = new Int32Array(new SharedArrayBuffer(16));
var wait = function (on, index) { return Atomics.waitAsync(on, index, 0, 60000).async; };
for (var i = 0; i < 6; i++) wait(view, 2);
wait(other, 2); wait(view, 1);
note("one", function () { return Atomics.notify(view, 2, 1); });
note("none", function () { return [0, -1, NaN, 0.9, null].map(function (n) { return Atomics.notify(view, 2, n); }).join(); });
note("fraction", function () { return Atomics.notify(view, 2, 1.9); });
note("another view", function () { return Atomics.notify(tail, 0, 2); });
note("rest", function () { return Atomics.notify(view, 2, undefined); });
note("empty", function () { return Atomics.notify(view, 2); });
note("neighbours", function () { return [Atomics.notify(view, 1), Atomics.notify(other, 2, Infinity)].join(); });
note("again", function () { wait(view, 2); return Atomics.notify(view, 2); });
note("past its deadline", function () {
  Atomics.waitAsync(view, 0, 0, 1);
  return [Atomics.wait(view, 0, 0, 30), Atomics.notify(view, 0)].join();
});
`));

  it("wakes in the order of the waits", () =>
    prints(
      `
wait("a", view, 0); wait("b", view, 0, 50); wait("c", view, 0); wait("other", view, 1, 5);
Atomics.notify(view, 0, 2);
wait("d", view, 0);
Atomics.notify(view, 0);
`,
      ["a ok", "b ok", "c ok", "d ok", "other timed-out"],
    ));

  it("times out by deadline, after every queued job, and leaves the rest pending", () =>
    prints(
      `
wait("30", view, 0, 30); wait("10", view, 0, 10); wait("10 too", view, 1, 10); wait("never", view, 0);
var steps = Promise.resolve();
for (var i = 0; i < 5; i++) steps = steps.then(function () {});
steps.then(function () {
  console.log("jobs");
  Atomics.waitAsync(view, 2, 0, 5).value.then(function (outcome) {
    console.log("5 " + outcome);
    wait("5 + 15", view, 2, 15);
  });
});
`,
      ["jobs", "5 timed-out", "10 timed-out", "10 too timed-out", "5 + 15 timed-out", "30 timed-out"],
    ));

  it("counts a blocking wait's time", () =>
    prints(
      `
wait("early", view, 0, 50);
console.log(Atomics.wait(view, 1, 0, 45));
wait("late", view, 0, 10);
`,
      ["timed-out", "early timed-out", "late timed-out"],
    ));

  it("aborts by name where the program does not spell waitAsync", async () => {
    await abortsAtRunTime(
      `var name = "wait" + String("Async"); Atomics[name](new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);`,
      runnerOptions(),
      "call through a value of a built-in the realm cannot call",
    );
  });

  // §25.4 Atomics.pause ( ) has no parameter; node 25 still throws the TypeError of an earlier draft for a count that is
  // no integral Number, so those answers are compared with the specification's.
  it("answers undefined to a pause, whatever its arguments", async () =>
    expect(
      await printedWithoutAborts(
        `
var poison = { valueOf: function () { throw new RangeError(); } };
var answers = [1.5, "1", {}, Infinity, NaN, null, true, Symbol(), poison].map(function (count) { return Atomics.pause(count); });
console.log(answers.every(function (answer) { return answer === undefined; }) + " " + answers.length);
`,
        runnerOptions(),
      ),
    ).toEqual(["true 9"]));

  it("holds pause as node does", () =>
    agrees(`
note("absent", function () { return Atomics.pause(); });
note("integral", function () { return [undefined, 0, -0, 1, -7, 1e300].map(Atomics.pause).join(); });
note("shape", function () { return Atomics.pause.name + Atomics.pause.length; });
note("new", function () { return new Atomics.pause(); });
`));

  it("lists the own keys of Atomics with their descriptors", () =>
    agrees(`
note("keys", function () {
  return Reflect.ownKeys(Atomics).map(function (key) {
    var d = Reflect.getOwnPropertyDescriptor(Atomics, key);
    return [String(key), typeof d.value, d.writable, d.enumerable, d.configurable].join();
  }).sort().join("|");
});
`));
});
