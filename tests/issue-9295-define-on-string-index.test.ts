// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const NAME = `function name(f) { try { return typeof f(); } catch (e) { return e.name; } }`;

describe("#9295 a define at an index of a String object", () => {
  it.each([
    [
      "Object.defineProperty takes only what changes nothing",
      `${NAME} var s = new String("ab"), out = [];
       function define(k, d) { out.push(name(function () { return Object.defineProperty(s, k, d); })); }
       define("0", { value: "x" }); define("0", { value: "a" }); define("1", { enumerable: false }); define("1", { enumerable: true, writable: false });
       define("0", { get: function () {} }); define("0", {}); define(1, { configurable: true }); define("2", { value: 5, enumerable: true });
       define("01", { value: 6 }); define("length", { value: 3 }); define("length", { value: 2 });
       out = out.concat([s[0], s[1], s[2], s["01"], Object.getOwnPropertyNames(s).join("|"), Object.keys(s).join("|")]).join();`,
    ],
    [
      "Reflect.defineProperty answers so, and stores no second property",
      `var s = new String("ab"), k = ["0", "1", "2"], out = [Reflect.defineProperty(s, k[0], { value: "x" }), Reflect.defineProperty(s, k[0], { value: "a" }),
         Reflect.defineProperty(s, "1", { value: "b", writable: true }), Reflect.defineProperty(s, k[2], { value: 1 })];
       out = out.concat([Object.getOwnPropertyNames(s).join("|"), s[0], s[2]]).join();`,
    ],
    [
      "through proxies, and of an object that is not extensible",
      `${NAME} var s = new String("str"), p = new Proxy(new Proxy(s, {}), {}), out = [Reflect.defineProperty(p, "4", { value: 4 }), s[4],
         name(function () { return Object.defineProperty(p, "0", { value: "x" }); }), Reflect.defineProperty(p, "0", { value: "s" })];
       Object.preventExtensions(s); out = out.concat([Reflect.defineProperty(p, "foo", { value: 5 }), Reflect.defineProperty(p, "0", { value: "s" }),
         name(function () { return Object.defineProperty(s, "9", { value: 1 }); }), Object.getOwnPropertyNames(s).join("|")]).join();`,
    ],
    [
      "the attributes are read first, once and in order",
      `${NAME} var log = [], s = new String("ab");
       var d = {}; ["writable", "value", "get", "enumerable", "configurable"].forEach(function (n) {
         if (n !== "get") Object.defineProperty(d, n, { enumerable: true, get: function () { log.push(n); return n === "value" ? "a" : n === "enumerable"; } }); });
       var out = [name(function () { return Object.defineProperty(s, "0", d); }), log.join("|"), name(function () { return Object.defineProperty(s, "0", 1); }),
         name(function () { return Object.defineProperty(s, "0", { get: 1 }); })].join();`,
    ],
  ])("%s", { timeout: 120_000 }, (_name, source) => agreesWithNode(source, true, runnerOptions()));
});
