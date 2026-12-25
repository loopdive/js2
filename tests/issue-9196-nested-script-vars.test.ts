// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9196 — on the Prepared path a Script's `var` in a `with` body, a block or a loop is a property of the global object
// as a top-level one is, and a `with` statement takes no `var` off the object. A `var` the program never reads through
// the object stays a binding.
import { describe, expect, it } from "vitest";
import { abortsAtRunTime, runPrepared, runnerOptions, scriptRealmOut } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
/** `body` with `is(actual, expected)`, once as written and once with a wrong expectation at the end. */
async function holds(body: string) {
  const is = `function is(actual, expected) { if (actual !== expected) throw String(actual); }\n`;
  expect(await runPrepared(is + body, runnerOptions())).toBe("returned");
  expect(await runPrepared(`${is}${body}\nis(1, 2);`, runnerOptions())).toBe("threw");
}

describe("#9196 — a Script's nested vars on the global object", () => {
  it.each([
    [
      "a var a with body declares, and the object's own property of a name",
      `var a = 1; var o = { a: 2, own: 0 };
with (o) { var f = function () { return a; }; var own = 3; }
is(this.hasOwnProperty("f"), true); is("f" in o, false); is(this.f(), 2); is(this.a, 1); is(o.own, 3); is(this.own, undefined);`,
    ],
    [
      "writes of outer vars in a function's with body",
      `var p = 2, q = 3; var o = { p: 1 };
(function () { with (arguments) { callee = 1; q = 5; } })(); is(this.q, 5); is(this.callee, undefined);
function f() { with (o) { p++; q++; } } f(); is(this.p, 2); is(this.q, 6); this.q = 7; with (o) is(q, 7);`,
    ],
    [
      "vars of blocks, branches, loops and switches",
      `is(this.v, undefined); is("v" in this, true); if (true) { var v = 1; this.v = 5; is(v, 5); }
for (var i = 0; i < 2; i++) { var last = i; } is(this.i, 2); is(this.last, 1); this.i = 9; is(i, 9);
switch (1) { case 1: var z = 3; } is(this.z, 3); try { throw 1; } catch (e) { var t = e; } is(this.t, 1);`,
    ],
    [
      "one name declared at top level and in a loop",
      `for (var i = 0; i < 2; i++) var last = i; var i; is(this.i, 2); this.i = 9; is(i, 9); is(last, 1);`,
    ],
    [
      "a var that redeclares a catch parameter, which its initializer writes",
      `var m = "init"; try { throw "in"; } catch (m) { var m = m + "!"; is(m, "in!"); is(this.m, "init"); } is(m, "init");
try { throw 1; } catch (e) { var e = 5; is(e, 5); } is(e, undefined); is(this.e, undefined);
try { throw 1; } catch (n) { for (var n = 0; n < 2; n++) {} is(n, 2); } is(this.n, undefined);`,
    ],
    [
      "every var where a with statement takes the global object",
      `with (this) { var x = 1; x++; for (var y = 0; y < 2; y++) {} } is(x, 2); is(this.x, 2); is(y, 2);`,
    ],
  ])("%s", (_label, source) => holds(source), SLOW);
});

it(
  "leaves the var of a loop a binding where the global object only escapes, and aborts for its key",
  () =>
    abortsAtRunTime(
      `var g = this; for (var i = 0; i < 2; i++) {} g.i; var out = "";`,
      runnerOptions(),
      undefined,
      scriptRealmOut,
    ),
  SLOW,
);
