// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("reads flags after conversion and re-reads exec after an empty Unicode match", async () => {
  await agreesWithNode(
    `
    var trace = "", match = RegExp.prototype[Symbol.match];
    var rx = {
      lastIndex: 9,
      get flags() { trace += "f"; return "gu"; },
      exec: function(s) {
        trace += "e" + this.lastIndex + s.length;
        this.exec = function(){ trace += "n" + this.lastIndex; return null; };
        return {0: ""};
      }
    };
    var answer = match.call(rx, {toString:function(){trace+="s";return "😀";}});
    var out = trace + "|" + answer.length + "|" + answer[0] + "|" + rx.lastIndex;
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("preserves a non-global result by identity and rejects a primitive result", async () => {
  await agreesWithNode(
    `
    var match = RegExp.prototype[Symbol.match], item = {}, out = "";
    var rx = {flags:"",exec:function(){return item;}};
    out += match.call(rx, "x") === item;
    rx.exec = function(){return 1;};
    try { match.call(rx,"y"); } catch (e) {out += "|" + (e instanceof TypeError);}
    try { match.call(false,{toString:function(){out+="bad";return "";}}); }
    catch (e) {out += "|" + (e instanceof TypeError);}
    out += "|" + match.name + "|" + match.length;
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("propagates an abrupt lastIndex setter before calling exec", async () => {
  await agreesWithNode(
    `
    var out = "", rx = {
      flags: "g", set lastIndex(v){out += "s" + v; throw 17;},
      exec: function(){out += "bad";return null;}
    };
    try {RegExp.prototype[Symbol.match].call(rx,"x");} catch(e){out+="|"+e;}
    var all = /a/g[Symbol.match]("aba");
    out += "|" + all.length + "|" + all[1];
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);
