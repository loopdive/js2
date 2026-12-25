// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The `constructor` lookups and jobs of a `for await` over a sync iterator (AsyncFromSyncIteratorContinuation, §27.1.5.4)
// on the Prepared path: one lookup for a promise among the values, one for the await of the result object's promise.
import { afterEach, it, vi } from "vitest";
import { TICKS, printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const LOOKUPS = `var logs = false, lookups = 0;
Object.defineProperty(Promise.prototype, "constructor", { configurable: true, get() { if (logs) lookups++; return Promise; } });
var said = function (s) { print(tick + " " + lookups + " " + s); };
`;

it("looks `constructor` up as often as the specification does, in the same jobs", { timeout: 120_000 }, () =>
  printsAsNode(`${TICKS}${LOOKUPS}
var values = [Promise.resolve(1), 2, Promise.resolve(3)];
var loop = async function () { said("start"); logs = true; for await (var x of values) said("value " + x); said("end"); logs = false; };
loop();
ticks(20);`),
);

it("closes the iterator where the lookup on a value throws", { timeout: 120_000 }, () =>
  printsAsNode(`${TICKS}
print("start");
var bad = Promise.resolve(1), closed = 0;
Object.defineProperty(bad, "constructor", { get() { throw "lookup"; } });
var iterable = {};
iterable[Symbol.iterator] = function () {
  return { next() { return { value: bad, done: false }; }, return() { closed++; return {}; } };
};
var loop = async function () { try { for await (var x of iterable) print("value"); } catch (e) { print(e + " " + closed); } };
loop();
ticks(20);`),
);
