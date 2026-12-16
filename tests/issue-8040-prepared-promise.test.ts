// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8040 — on the Prepared path `Promise` is a realm constructor (§27.2): its identity, %Promise.prototype% with
// `then`, `catch` and `finally` as non-enumerable members of the right `name` and `length`, and the prototype's own
// @@toStringTag agree with node, as do the constructor's TypeErrors (a call without `new`, an executor that is not
// callable). A promise itself is not modelled yet: constructing one and calling a member are the run-time abort by
// name, and a static the identity row lacks is the compile refusal by name. Each compile takes seconds, so the
// sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, gapText, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it(
  "Promise and %Promise.prototype%: identity, descriptors, members and @@toStringTag",
  async () =>
    agreesWithNode(
      `var parts = [typeof Promise, Promise.length, Promise.name, Object.getPrototypeOf(Promise.prototype) === Object.prototype,
  Promise.prototype.constructor === Promise, Object.prototype.toString.call(Promise.prototype),
  Promise.prototype[Symbol.toStringTag]];
var d = Object.getOwnPropertyDescriptor(Promise, "prototype");
parts.push(d.writable, d.enumerable, d.configurable);
var names = ["catch", "finally", "then"];
for (var i = 0; i < names.length; i++) {
  var m = Object.getOwnPropertyDescriptor(Promise.prototype, names[i]);
  parts.push(typeof m.value, m.value.name, m.value.length, m.writable, m.enumerable, m.configurable);
}
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "the constructor's TypeErrors: a call without new and an executor that is not callable",
  async () =>
    agreesWithNode(
      `var parts = [];
try { Promise(function () {}); } catch (e) { parts.push(e.constructor === TypeError); }
var values = [undefined, null, 1, "f", {}];
for (var i = 0; i < values.length; i++) {
  try { new Promise(values[i]); } catch (e) { parts.push(e.constructor === TypeError); }
}
try { new Promise(); } catch (e) { parts.push(e.constructor === TypeError); }
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "what the realm cannot answer is the run-time abort or the compile refusal by name",
  async () => {
    await abortsAtRunTime(
      `var p = new Promise(function () {});`,
      runnerOptions(),
      "new Promise(executor) needs the realm's promise states and job queue",
    );
    await abortsAtRunTime(
      `var r = Promise.prototype.then.call({ then: 1 });`,
      runnerOptions(),
      "call through a value of a built-in the realm cannot call",
      () => undefined,
    );
    expect(await refusal(`var r = Promise.resolve(1);`, runnerOptions())).toContain(
      gapText("Promise.resolve is not reachable on this path yet (#7350 B3bc)"),
    );
  },
  SLOW,
);
