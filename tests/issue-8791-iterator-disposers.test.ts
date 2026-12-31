// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8791: a resource that is an iterator is disposed by its `return`, which %IteratorPrototype%[@@dispose] and
// %AsyncIteratorPrototype%[@@asyncDispose] call. The expected answers of the asynchronous rows are written out from the
// specification: node 25 still passes `return` an `undefined`.
import { expect, it } from "vitest";
import { agreesWithNode, printedWithoutAborts, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 900_000;

it(
  "holds the disposer of %IteratorPrototype%, which calls `return` of any object",
  () =>
    agreesWithNode(
      `var P = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));
var dispose = P[Symbol.dispose], own = Object.getOwnPropertyDescriptor(P, Symbol.dispose), count = -1;
var out = [typeof dispose, dispose.name, dispose.length, own.writable, own.enumerable, own.configurable];
out.push(dispose.call({ return() { count = arguments.length; return 7; } }), count);
[null, undefined, 1, { return: 3 }, { return: null }, { get return() { throw new RangeError(); } }].forEach(function (v) {
  try { out.push(dispose.call(v)); } catch (e) { out.push(e.name); }
});
out = out.map(String).join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it.each([
  ["a declaration", `{ using it = g(); log.push(it.next().value); }`],
  ["a DisposableStack", `var stack = new DisposableStack(); stack.use(g()).next(); stack.dispose();`],
  ["one whose parameter takes iterators of every kind", `[g(), [1].values(), new Map().entries()].forEach(use);`],
])(
  "closes a generator that is the resource of %s",
  (_, program) =>
    agreesWithNode(
      `var log = [];
function* g() { try { yield 1; yield 2; } finally { log.push("closed"); } }
function use(value) { using it = value; it.next(); log.push("used"); }
${program}
var out = log.join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "settles the promise of %AsyncIteratorPrototype%'s disposer by what `return` answers",
  async () => {
    const program = `async function* g() { try { yield 1; } finally { console.log("closed"); } }
var dispose = Object.getPrototypeOf(Object.getPrototypeOf(g.prototype))[Symbol.asyncDispose];
console.log(dispose.name + dispose.length);
async function main() {
  { await using it = g(); await it.next(); console.log("body"); }
  console.log(await dispose.call({ return() { console.log(arguments.length); return Promise.resolve(5); } }));
  console.log(await dispose.call({}));
  for (var iterator of [
    { get return() { throw 1; } }, { return() { throw 2; } }, { return() { return Promise.reject(3); } },
    { return: 4 }, undefined,
  ])
    try { await dispose.call(iterator); console.log("none"); } catch (e) { console.log(typeof e === "number" ? e : e.name); }
}
main();`;
    const lines = await printedWithoutAborts(program, runnerOptions());
    expect(lines.join()).toBe("[Symbol.asyncDispose]0,body,closed,0,undefined,undefined,1,2,3,TypeError,TypeError");
  },
  SLOW,
);
