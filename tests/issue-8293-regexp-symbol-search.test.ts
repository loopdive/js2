// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("restores negative zero before reading the result index and respects a custom exec", async () => {
  await agreesWithNode(
    `
    var search = RegExp.prototype[Symbol.search], trace = "", prior = -0;
    var rx = {
      get lastIndex() { trace += "g"; return prior; },
      set lastIndex(v) { trace += "s"; prior = v; },
      exec: function(s) {
        trace += s;
        this.lastIndex = 4;
        return {get index() { trace += "i"; return "result"; }};
      }
    };
    var answer = search.call(rx, {toString: function() { trace += "t"; return "x"; }});
    var out = answer + "|" + trace + "|" + (1 / prior) + "|" + /b/[Symbol.search]("abc");
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("does not restore lastIndex after abrupt exec or coerce the subject for a primitive receiver", async () => {
  await agreesWithNode(
    `
    var search = RegExp.prototype[Symbol.search], out = "";
    var rx = {lastIndex: 9, exec: function() { this.lastIndex = 3; throw 42; }};
    try { search.call(rx, "a"); } catch (e) { out += e + "|" + rx.lastIndex; }
    try { search.call(1, {toString:function(){out += "bad"; return "";}}); }
    catch (e) { out += "|" + (e instanceof TypeError); }
    out += "|" + search.name + "|" + search.length;
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);
