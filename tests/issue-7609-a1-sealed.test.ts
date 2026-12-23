// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7609 A1 — the routes by which a program reads, writes or converts the global object without naming it. The object
// holds the Script's bindings (#8143), so each agrees with node, but for its host-defined tag, which ends at the
// run-time abort. The twin takes the same routes on an ordinary object.
import { runInNewContext } from "node:vm";
import { afterEach, describe, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;
const LIVE_FUNCTIONS = "var f = function(){ return 1; }; f();";

describe("#7609 A1 — the global object through an alias", () => {
  // Two programs: (#7671) one that calls Object.create aborts at the conversion in `cat`.
  it.each([
    [
      "reads, writes, enumeration, conversion",
      "function rd(o){ return o.x; } function cat(a){ return a + ''; }" +
        " var out = String(p.x); p.y = 2; out = out + String(p['y']); var n = 0; for (var k in p) n++; out = out + String(n);" +
        " Object.defineProperty(p, 'z', {value: 3}); out = out + String(p.z) + String(p.hasOwnProperty('x'));" +
        " var g = p; out = out + String(g.x); var c = function(){ return g.x; }; out = out + String(c()); var o = {k: p};" +
        " out = out + String(o.k.x) + String(rd(p)) + cat(p);",
    ],
    [
      "its tag, a derived object",
      "var out = Object.prototype.toString.call(p); var q = Object.create(p);" +
        " out = out + String(q.x) + String(p.isPrototypeOf(q));",
    ],
  ])(
    "twin: an ordinary object answers %s",
    (_label, body) => agreesWithNode(`var p = {x: 1}; ${LIVE_FUNCTIONS} ${body}`, true, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it.each([
    [
      "a read through a declaration's parameter",
      "function rd(o){ return o.x; } var y = 2; var out = String(rd(this)) + String(this.y);",
    ],
    [
      "a read through an object literal's field",
      "var y = 2; var o = {k: this}; var out = String(o.k.x) + String(o.k.y);",
    ],
    ["a concatenation through a parameter (ToPrimitive)", "function cat(a){ return a + ''; } var out = cat(this);"],
    [
      "Object.defineProperty on it",
      "Object.defineProperty(this, 'a1Probe', {value: 1});" +
        " var out = String(a1Probe) + String(Object.getOwnPropertyDescriptor(this, 'a1Probe').writable);",
    ],
    [
      "its hasOwnProperty",
      `${LIVE_FUNCTIONS} var out = String(this.hasOwnProperty('x')) + String(this.hasOwnProperty('f'));`,
    ],
    [
      "a read through an object whose prototype it is",
      "var o = Object.create(this); var out = String(o.x) + String(o.o === o);",
    ],
    ["an error message's conversion", "var out = new Error(this).message;"],
  ])("agrees on %s", (_label, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), SLOW);

  it(
    "ends Object.prototype.toString of it at the run-time abort: its tag is the host's",
    () =>
      abortsAtRunTime("var v = Object.prototype.toString.call(this);", runnerOptions(), undefined, (body) =>
        runInNewContext(body, {}),
      ),
    SLOW,
  );
});
