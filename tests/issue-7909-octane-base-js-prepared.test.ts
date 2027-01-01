// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7909) The three shapes in Octane's shared `base.js` that stopped seven Octane benches at module init on the
// Prepared path: a conditional with a function-expression arm (`this.Setup = setup ? setup : function() {}`), a
// reassigned parameter a nested function captures (`skipBenchmarks = … ? [] : skipBenchmarks` in `RunSuites`), and
// `Date.now` read as a value (`performance.now || … || Date.now`). A native program has no clock: (#8154) its time is
// frozen at the epoch, so a call of `Date.now` answers +0 (node's answer is the shape, not the value).
import { it } from "vitest";
import { mainRealmOut } from "./helpers/node-out.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string, realm = freshRealmOut) => agreesWithNode(source, true, runnerOptions(), realm);

it("joins a function-expression arm of a conditional on the carrier", async () => {
  await agrees(`function Benchmark(setup, tearDown, minIterations) {
  this.Setup = setup ? setup : function () { return "default setup"; };
  this.TearDown = tearDown ? tearDown : function () { return "default teardown"; };
  this.minIterations = minIterations ? minIterations : 32;
}
var plain = new Benchmark(null, undefined, 0);
var given = new Benchmark(function () { return "own setup"; }, null, 4);
var out = [plain.Setup(), plain.TearDown(), plain.minIterations, given.Setup(), given.minIterations, typeof plain.Setup].join(",");`);
}, 180_000);

it("shares a reassigned parameter with the functions inside its function", async () => {
  await agrees(`var Suite = {};
Suite.RunSuites = function (runner, skipBenchmarks) {
  skipBenchmarks = typeof skipBenchmarks === "undefined" ? [] : skipBenchmarks;
  function RunStep() { return skipBenchmarks.length; }
  return RunStep();
};
function counter(p) { function inc() { p = p + 1; } inc(); inc(); return p; }
var late = function (p) { p = p * 2; var read = function () { return p + 1; }; p = p + 10; return read(); };
class Holder { constructor(p) { p = p + 1; this.read = function () { return p; }; } }
var out = [Suite.RunSuites(null), Suite.RunSuites(null, ["a", "b"]), counter(5), late(3), new Holder(4).read()].join(",");`);
}, 180_000);

// A script var preserves the supplied clock (#10695). Node's empty vm context has no performance.
it("keeps the existing performance.now in Octane's script header", async () => {
  await agrees(
    `var performance = performance || {};
var before = performance.now;
performance.now = (function () { return performance.now || performance.mozNow || Date.now; })();
var out = [typeof before, performance.now === before, performance.now === Date.now].join(",");`,
    mainRealmOut,
  );
}, 180_000);

it("reads Date.now as a function value when the clock is missing", async () => {
  await agrees(`var clock = clock || {};
var f = clock.now || clock.mozNow || Date.now;
var held = { now: function () { return 7; } };
var g = (function () { return held.now || Date.now; })();
var out = [typeof f, f.length, f.name, String(f === Date.now), g()].join(",");`);
}, 180_000);

for (const [shape, call] of [
  ["through a value", "(function () { var f = Date.now; return f(); })()"],
  ["directly", "Date.now()"],
])
  it(`calls Date.now ${shape}: a native program's time is frozen at the epoch`, async () => {
    await agrees(`var t = ${call};\nvar out = [typeof t, t === t, t >= 0, new Date().getTime() >= 0].join(",");`);
  }, 180_000);
