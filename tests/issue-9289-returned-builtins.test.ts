// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9289) A JavaScript function may return a built-in constructor, function or namespace object.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("returns built-ins that a call, a construction and a member read use", async () => {
  await agreesWithNode(
    `
    function list() { return Array; }
    function encode() { return encodeURI; }
    function big() { return BigInt; }
    function math() { return Math; }
    function json() { return JSON; }
    function either(flag) { return flag ? Array : Object; }
    var out = [
      new (list())(3).length, list()(2).length, list() === Array, encode()("a b"), String(big()(7)),
      math().max(1, 5), json().stringify({ a: 1 }), either(false) === Object, typeof either(true),
      Function("return Date")() === Date, Function("return Reflect")().ownKeys({ b: 1 }).join(),
    ].join("|");`,
    true,
    runnerOptions(),
  );
}, 60_000);
