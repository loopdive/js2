// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8693 — `class extends` a proxy on the standalone Prepared path: a proxy is a constructor where its innermost target
// is one, asked before the heritage's `prototype` is read, so no trap runs where it is none.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;

it(
  "a proxy of what is no constructor is a TypeError, and no trap runs",
  () =>
    agreesWithNode(
      `var r = [], traps = 0;
function trap() { traps++; }
var h = { get: trap, getPrototypeOf: trap, construct: trap };
function define(heritage) {
  try { class A extends heritage {} r.push("made"); } catch (e) { r.push(e instanceof TypeError); }
}
var arrow = () => {};
define(new Proxy(arrow, h));
define(new Proxy(arrow.bind(), h));
define(new Proxy(function* () {}, h));
define(new Proxy({ m() {} }.m, h));
define(new Proxy(Math.max, h));
define(new Proxy({}, h));
define(new Proxy(new Proxy(arrow, h), h));
define(function () {});
var out = r.join() + traps;`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it.each(["class B {}", "function B() {}", "var B = Array;"])(
  "a class extends a proxy of a constructor (#9756): %s",
  async (target) => {
    await agreesWithNode(
      `${target} var p = new Proxy(B, {}); class A extends p {}
var a = new A(), out = [a instanceof A, a instanceof B, Object.getPrototypeOf(A) === p, Array.isArray(a)].join();`,
      true,
      runnerOptions(),
    );
  },
  SLOW,
);
