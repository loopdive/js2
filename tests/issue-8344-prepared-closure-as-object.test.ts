// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8344) Closures as objects on the Prepared whole-program path (standalone): a closure-typed local is a function
// object, so a member read or write on it boxes it as its function value (`memberCarrier`), as the element read and
// the compound write already did, and a thrown closure crosses the exception carrier the same way. Before #8344 the
// named write refused ("property assignment on closure()->dynamic is not in slice 4") and the throw had no carrier
// kind ("coerce.to_externref of a value of type closure").
import { afterEach, describe, expect, it, vi } from "vitest";
import { agreesWithNode, runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

/** A closure pulls in the native realm, whose emission takes tens of seconds on a loaded box. */
const SLOW = 240_000;

afterEach(() => vi.restoreAllMocks());

describe("#8344 own properties of a closure-typed local", () => {
  it(
    "creates, reads and updates own properties in the named and element forms",
    async () => {
      await agreesWithNode(
        `var out = "";
(function () {
  var f = function (a, b) { return a + b; };
  f.x = 1;
  f["y"] = 2;
  f.x = f.x + 10;
  f.y += 1;
  out = "" + f.x + f["y"] + f.length + typeof f.z + f(1, 2) + ("x" in f);
})();`,
      );
    },
    SLOW,
  );

  it(
    "a constructor returning a closure with an own property hands that function to new",
    async () => {
      await agreesWithNode(
        `var out = "";
var F = function (arg1, arg2) {
  this.first = arg1;
  var g = function (arg) { return arg + "BA"; };
  g.prop = arg2;
  return g;
};
var instance = new F("one", "two");
out = typeof instance.first + instance.prop + instance("SAM");`,
      );
    },
    SLOW,
  );

  it(
    "strict code writing .caller and .arguments of a function instance throws the realm's TypeError",
    async () => {
      await agreesWithNode(
        `"use strict";
var out = "";
(function () {
  var foo = function () {};
  try { foo.caller = 20; } catch (e) { out += "" + (e instanceof TypeError) + (e.constructor === TypeError); }
  try { foo.arguments = 20; } catch (e) { out += "" + (e instanceof TypeError) + (e.constructor === TypeError); }
})();`,
      );
    },
    SLOW,
  );
});

describe("#8344 a thrown closure", () => {
  it(
    "is the caught function value, which the catch block calls",
    async () => {
      await agreesWithNode(
        `var out = "";
(function () {
  try {
    throw function (v) { return v + 7; };
  } catch (e) {
    out = "" + e(1) + typeof e;
  }
})();`,
      );
    },
    SLOW,
  );

  it(
    "keeps the catch binding writable to another function value",
    async () => {
      expect(
        await runPrepared(
          `var result;
(function () {
  try {
    throw function () { return "thrown"; };
  } catch (e) {
    var obj = {};
    obj.test = function () { return "replaced"; };
    e = obj.test;
    result = e();
  }
})();
if (result !== "replaced") throw 1;`,
          runnerOptions(),
        ),
      ).toBe("returned");
    },
    SLOW,
  );
});
