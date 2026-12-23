// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("keeps a single initialized function identity through publication and resume", async () => {
  await agreesWithNode(
    `
var effects = 0;
function observe(f) { effects++; return f; }
class C {
 *m({x}) {
   var f = observe(function saved() { return x; });
   yield f;
   yield f;
 }
}
var it = new C().m({x:7});
var out = "" + effects;
var a = it.next().value;
var b = it.next().value;
out += "|" + effects + "|" + (a===b) + "|" + a.name + "|" + a() + "|" + it.next().done;
`,
    true,
    runnerOptions(),
  );
}, 180000);

it("preserves callback identity, order and exception handling in a generator", async () => {
  await agreesWithNode(
    `
var log = "";
function consume(f) { log += f(); throw 4; }
class C { static *m([x]) {
  try { consume(function () { return x; }); } catch(e) { yield e; }
  yield x;
} }
var it = C.m([3]);
var out = log + "|" + it.next().value + "|" + log + "|" + it.next().value;
`,
    true,
    runnerOptions(),
  );
}, 180000);
