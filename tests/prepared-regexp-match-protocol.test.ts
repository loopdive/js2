// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("matches a fresh RegExp literal after unrelated computed property writes", async () => {
  await agreesWithNode(
    `
      function set(object, key) { object[key] = 1; }
      function scan(input) { return input.match(/^[0-7]+/)[0]; }
      var cache = {};
      set(cache, "unrelated");
      var out = scan("123a") + ":" + scan("07");
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);

it("checks the live RegExp exec method before matching a fresh literal", async () => {
  await agreesWithNode(
    `
    RegExp.prototype.exec = function () { return null; };
    var out = String("aaa".match(/a/) === null);
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);

it("uses Annex B substring bounds for a dynamic string receiver", async () => {
  await agreesWithNode(
    `
      function take(input, start, length) { return input.substr(start, length); }
      var log = { value: "" };
      var input = { substr: String.prototype.substr,
        toString: function () { log.value += "s"; return "abcd"; } };
      var start = { valueOf: function () { log.value += "i"; return -3.1; } };
      var length = { valueOf: function () { log.value += "l"; return 2.9; } };
      var out = take(input, start, length) + ":" + log.value
        + ":" + take("a💡b", 1, 2) + ":" + take("abcd", 2) + ":" + take("abcd", -Infinity, Infinity)
        + ":" + take("abcd", Infinity, 1) + ":" + take("abcd", 1, -2) + ":" + take("abcd", NaN, 1);
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);
