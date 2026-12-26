// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9588 — three answers of the Prepared path that a program without the Test262 prelude shows: another realm in a program
// that never names its own global object, a Script's `var` of a name it reads off another realm, and `Date.prototype`
// itself as an operand of `+`.
import { createContext, runInContext, runInNewContext } from "node:vm";
import { describe, it, expect } from "vitest";
import { agreesWithNode, freshRealmOut, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

const OTHER = `var $262 = { createRealm: function () { return { global: __js2wasm_create_realm() }; } };
var other = $262.createRealm().global;
`;
const inTwoRealms = (source: string): string =>
  String(
    runInContext(`${source}\nout;`, createContext({ __js2wasm_create_realm: () => runInNewContext("globalThis") })),
  );

describe("#9588 realms and Date.prototype in small programs", { timeout: 300_000 }, () => {
  it("answers another realm's global object where the program names no global object of its own", () =>
    agreesWithNode(
      `${OTHER}var out = typeof other.Map + (other.Map === Map ? " same" : " another");`,
      true,
      runnerOptions(),
      inTwoRealms,
    ));

  it.each(["this.Map", "globalThis.Map"])(
    "refuses a var of a built-in's name that the program also reads off another realm (%s)",
    async (read) => {
      const message = await refusal(`${OTHER}var Map = 5; other.Map; ${read};`, runnerOptions());
      expect(message).toContain("script var 'Map' binds the global's existing Map");
    },
  );

  it("keeps a var of a built-in's name beside the same name of another realm", () =>
    agreesWithNode(
      `${OTHER}var Map = other.Map, Set = 5, ns = { Set: 1 };
var out = [new Map() instanceof other.Map, typeof other.Set, ns.Set + Set].join();`,
      true,
      runnerOptions(),
      inTwoRealms,
    ));

  it.each(["Date.prototype", "new Date(0)", "Object.create(Date.prototype)"])("adds %s as its string", (value) =>
    agreesWithNode(
      `Date.prototype.toString = function () { return "text"; };
Date.prototype.valueOf = function () { return 1; };
var out = ${value} + 1;`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  );
});
