// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("reads inherited methods on primitive receivers before arguments and preserves strict this", async () => {
  await agreesWithNode(
    `
    var trace = "", out = "", flag = false, number = 1.5;
    Object.prototype.exec = RegExp.prototype.exec;
    Object.prototype.test = RegExp.prototype.test;
    try { flag.exec("x"); } catch (e) { out += e instanceof TypeError; }
    try { number.test("x"); } catch (e) { out += e instanceof TypeError; }
    Object.defineProperty(Object.prototype, "exec", {
      configurable: true,
      get: function() {
        "use strict";
        trace += "get:" + typeof this;
        return function(arg) { "use strict"; return typeof this + ":" + this + ":" + arg; };
      }
    });
    function arg() { trace += "arg"; return 7; }
    out += "|" + flag.exec(arg()) + "|" + trace;
    Number.prototype.test = function(s) { "use strict"; return typeof this + ":" + this + s; };
    out += "|" + number.test("x");
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("preserves detached exec and test identity, receiver checks and explicit this", async () => {
  await agreesWithNode(
    `
    var savedExec = RegExp.prototype.exec, savedTest = RegExp.prototype.test, out = "";
    var poison = {toString: function() { out += "bad"; return ""; }};
    try { savedExec(poison); } catch (e) { out += e instanceof TypeError; }
    try { savedTest(poison); } catch (e) { out += e instanceof TypeError; }
    var rx = /b/g;
    out += "|" + savedExec.call(rx, "abc").index + "|" + rx.lastIndex;
    out += "|" + savedTest.call(rx, "abc") + "|" + rx.lastIndex;
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);
