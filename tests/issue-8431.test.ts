// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("splits by a RegExp with an own property, with captures, limits and code points", async () => {
  await agrees(`
    var S = Symbol.split, out = "";
    function own(rx) { rx.x = 1; return rx; }
    function t(rx, text, limit) { var a = own(rx)[S](text, limit); out += a.length + ":" + a.join() + "|"; }
    t(/(b)|(c)/, "abacad");
    t(/(b)|(c)/, "abacad", 0);
    t(/(b)|(c)/, "abacad", 2);
    t(/(b)|(c)/, "abacad", 3);
    t(/(b)|(c)/, "abacad", -1);
    t(/(b)|(c)/, "abacad", 4294967298);
    t(/(b)|(c)/, "abacad", 1 / 0);
    t(/b/, "");
    t(/(?:)/u, "");
    t(/(?:)/u, "a\\ud83d\\ude00b");
    t(/$/, "ab");
    out += own(/(?:)/)[S]("a\\ud83d\\ude00b").length;
  `);
}, 600000);

it("runs a custom species with the flags and lastIndex of the specification", async () => {
  await agrees(`
    var log = "", ctor = {};
    ctor[Symbol.species] = Matcher;
    function Matcher(pattern, flags) {
      var calls = 0;
      log += "N" + flags;
      this.exec = function () {
        log += "e" + this.lastIndex + ";";
        if (++calls !== 2) return null;
        this.lastIndex = 2;
        var match = { index: 1, length: 3 };
        match[1] = "capture";
        return match;
      };
    }
    var rx = { constructor: ctor, get flags() { log += "F"; return "gi"; } };
    var parts = RegExp.prototype[Symbol.split].call(rx, "abcd", { valueOf: function () { log += "L"; return 9; } });
    var out = parts.length + "|" + parts.join() + "|" + log;
  `);
}, 600000);

it("constructs a species that is a proxy, or throws where its target is no constructor", async () => {
  await agrees(`
    var out = "";
    function split(species) {
      var re = /b/, ctor = {};
      ctor[Symbol.species] = species;
      re.constructor = ctor;
      try { out += re[Symbol.split]("abab").join() + "|"; } catch (e) { out += (e instanceof TypeError) + "|"; }
    }
    function Matcher(rx, flags) { out += flags; return new RegExp(rx, flags); }
    split(new Proxy(Matcher, {}));
    split(new Proxy(Matcher, { construct: function (target, args) { out += args.length; return new target(args[0], args[1]); } }));
    split(new Proxy(() => 1, {}));
  `);
}, 600000);

it("copies the RegExp before the limit's conversion can change it", async () => {
  await agrees(`
    var split = RegExp.prototype[Symbol.split], rx = /b/, out = "";
    out += split.call(rx, "abc", { valueOf: function () { rx.compile("c"); return 5; } }).join("-") + "|";
    try { split.call(rx, "abc", { valueOf: function () { throw "V"; } }); } catch (e) { out += e; }
    try { split.call({ constructor: 3 }, "a"); } catch (e) { out += e.name; }
  `);
}, 600000);
