// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #4269 — an object-literal method call did not bind its receiver.
 *
 * ```js
 * var obj = { x: 42, m: function () { return this.x; } };
 * obj.m();          // undefined  ← the defect
 * obj.m.call(obj);  // 42         ← already correct
 * ```
 *
 * A write through `this` must reach the object, an argument reads the `this` of its own function, and that one is back
 * after the call. An arrow function has none of its own.
 */
import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

async function check(source: string, expected: unknown): Promise<void> {
  expect((await js2Exports(source, { allowJs: true, fileName: "test.js" })).test!()).toStrictEqual(expected);
}

describe("#4269 object-literal method call binds its receiver", () => {
  it("reads this.x through a plain property call", async () => {
    await check(
      `var obj = { x: 42, m: function () { return this.x; } };
       export function test() { return obj.m(); }`,
      42,
    );
  });

  it("reads this.x through an element access with a literal key", async () => {
    await check(
      `var obj = { x: 42, m: function () { return this.x; } };
       export function test() { return obj["m"](); }`,
      42,
    );
  });

  it("reads this.x through an element access with a RUNTIME key", async () => {
    await check(
      `var obj = { x: 42, m: function () { return this.x; } };
       var k = "m";
       export function test() { return obj[k](); }`,
      42,
    );
  });

  it("binds the innermost receiver of a nested/chained receiver", async () => {
    await check(
      `var outer = { inner: { x: 7, m: function () { return this.x; } } };
       export function test() { return outer.inner.m(); }`,
      7,
    );
  });

  it("threads arguments alongside the receiver", async () => {
    await check(
      `var obj = { x: 40, m: function (a, b) { return this.x + a + b; } };
       export function test() { return obj.m(1, 2); }`,
      43,
    );
  });

  // THE load-bearing case: a wrong read is visible, a lost WRITE is not.
  it("writes through this onto the real receiver", async () => {
    await check(
      `var obj = { x: 1, m: function () { this.x = 99; return this.x; } };
       export function test() { obj.m(); return obj.x; }`,
      99,
    );
  });

  it("keeps this stable across a self-recursive method call", async () => {
    await check(
      `var obj = { n: 4, fact: function (k) { return k <= 1 ? 1 : k * this.fact(k - 1); } };
       export function test() { return obj.fact(4); }`,
      24,
    );
  });

  // ORDER: the argument reads the CALLER's `this`, through the same global the
  // install writes. Installing before the arguments are evaluated corrupts it.
  it("evaluates arguments before installing the receiver", async () => {
    await check(
      `var inner = { y: 5, n: function (v) { return this.y * 100 + v; } };
       var outer = { y: 9, m: function () { return inner.n(this.y); } };
       export function test() { return outer.m(); }`,
      509,
    );
  });

  // RESTORE: after the inner call returns, the outer frame's `this` is its own
  // receiver again.
  it("restores this after an inner method call returns", async () => {
    await check(
      `var inner = { y: 5, n: function () { return this.y; } };
       var outer = { y: 9, m: function () { var a = inner.n(); return a * 100 + this.y; } };
       export function test() { return outer.m(); }`,
      509,
    );
  });

  it("binds this for a strict-mode callee", async () => {
    await check(
      `var obj = { x: 42, m: function () { "use strict"; return this.x; } };
       export function test() { return obj.m(); }`,
      42,
    );
  });

  it("binds this on an object literal produced by a factory", async () => {
    await check(
      `function mk() { return { x: 13, m: function () { return this.x; } }; }
       var o = mk();
       export function test() { return o.m(); }`,
      13,
    );
  });

  // ── anti-regression ──

  it("does NOT bind a receiver for an arrow-valued property", async () => {
    // §14.2: an arrow has no `this` binding. `this` inside it is the enclosing
    // one, so a receiver install here would be a NEW wrong answer.
    await check(
      `var obj = { x: 42, m: () => 5 };
       export function test() { return obj.m(); }`,
      5,
    );
  });

  it("leaves a method-shorthand call alone (already correct)", async () => {
    await check(
      `var obj = { x: 42, m() { return this.x; } };
       export function test() { return obj.m(); }`,
      42,
    );
  });

  it("leaves a this-ignoring function property alone", async () => {
    await check(
      `var obj = { x: 42, m: function () { return 7; } };
       export function test() { return obj.m(); }`,
      7,
    );
  });

  it("keeps arr.push / re.test on their native fast paths", async () => {
    await check(
      `var a = [1, 2];
       var re = /ab/;
       export function test() { a.push(3); return re.test("ab") ? a.length : 0; }`,
      3,
    );
  });

  it("keeps an expando-stored member call correct (#4096)", async () => {
    await check(
      `var o = { x: 42 };
       o.m = function () { return this.x; };
       export function test() { return o.m(); }`,
      42,
    );
  });

  it("an argument of a call by a run-time key reads the caller's this", async () => {
    await check(
      `var inner = { y: 5, n: function (v) { return v; } };
       var k = "n";
       var outer = { y: 9, m: function () { return inner[k](this.y); } };
       export function test() { return outer.m(); }`,
      9,
    );
  });

  it("keeps .call on the same member correct", async () => {
    await check(
      `var obj = { x: 42, m: function () { return this.x; } };
       export function test() { return obj.m.call(obj); }`,
      42,
    );
  });
});
