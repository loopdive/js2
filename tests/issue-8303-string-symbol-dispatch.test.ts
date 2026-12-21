// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("looks up the matcher once and forwards the uncoerced receiver", async () => {
  await agreesWithNode(
    `
    var out = "", target = {toString:function(){throw 42;}}, pattern = {};
    Object.defineProperty(pattern, Symbol.match, {get:function(){
      out += "g";
      return function(x){out += (this === pattern) + "|" + (x === target);return 17;};
    }});
    var answer = String.prototype.match.call(target, pattern);
    out += "|" + answer;
 `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("reads the fresh RegExp search method after the pattern has been converted", async () => {
  await agreesWithNode(
    `
    var out = "", pattern = {toString:function(){
     out += "p";
     RegExp.prototype[Symbol.search] = function(s){out += this.source + s; return 42;};
     return "x";
    }};
    pattern[Symbol.search] = null;
    var answer = "abc".search(pattern);
    out += "|" + answer;
 `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("rejects non-callable methods before receiver conversion and observes the default matcher", async () => {
  await agreesWithNode(
    `
    var out = "", pattern = {};
    pattern[Symbol.match] = 4;
    try { String.prototype.match.call({toString:function(){out += "bad";return ""; }}, pattern); }
    catch(e) { out += e instanceof TypeError; }
    out += "|" + "ab".match(/b/)[0];
 `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);
