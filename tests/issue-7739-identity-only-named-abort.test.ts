// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7739 — what the realm does not model of a catalog row it holds only as an identity (`identityOnly`: the
// constructors, %RegExp.prototype%, %Date.prototype%, the global object) or holds fixed (`fixed`: `Object`'s statics)
// is unknown, so the kernel aborts: an own-key miss, its own keys, its [[Prototype]] link, a write to a fixed row. The
// abort fires in a function named for that row (`…:builtins:unmodelled:<catalog id>`), so a trap's innermost frame
// names it.
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import {
  DATE_PROTOTYPE_ID,
  initialObjectStringKeys,
  REGEXP_PROTOTYPE_ID,
} from "../src/runtime/contracts/native-realm-catalog.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;

it.each([
  ["an unmodelled RegExp.prototype key", "var f = /a/.compile;", "%RegExp.prototype%"],
  [
    "a partial String prototype's own names",
    "var n = Object.getOwnPropertyNames(String.prototype);",
    "%String.prototype%",
  ],
  [
    "a partial Array prototype's own names",
    "var n = Object.getOwnPropertyNames(Array.prototype);",
    "%Array.prototype%",
  ],
  ["RegExp.prototype's own names", "var n = Object.getOwnPropertyNames(RegExp.prototype);", "%RegExp.prototype%"],
  ["freezing Date.prototype with unmodelled symbol keys", "Object.freeze(Date.prototype);", "%Date.prototype%"],
  ["ToString of a constructor", "var s = String(Number);", "%Number%"],
  ["ToString of Array", "var s = String(Array);", "%Array%"],
  ["a write to a fixed static", "Object.keys = function () { return []; };", "%Object%"],
  // The integrity walk needs every own key, Symbols included, and the attributes of each. (An extensible receiver
  // answers isFrozen and isSealed false before any walk.)
  ["Object.seal of the partial realm root", "Object.seal(Object.prototype);", "%Object.prototype%"],
  [
    "Object.isSealed of a non-extensible partial Array prototype",
    "Object.preventExtensions(Array.prototype); var f = Object.isSealed(Array.prototype);",
    "%Array.prototype%",
  ],
])(
  "%s ends at the named abort of its row",
  async (_, source, row) =>
    // A fresh realm for node: a row may write a built-in, which must not reach this worker.
    expect(await abortsAtRunTime(source, preparedOptions(), undefined, (body) => runInNewContext(body, {}))).toMatch(
      new RegExp(`:builtins:unmodelled:${row}$`),
    ),
  SLOW,
);

const ID = "function id(x) { return x; }\n";

it.each([
  [
    "a call through an identity-only constructor value",
    `${ID}var out = String(id(Number).call(undefined, 7)) + typeof id(Number).call(undefined, "8") + id(Number).call(undefined);`,
  ],
  [
    "Object.freeze of Object, which holds all its own keys",
    "Object.freeze(Object); var out = String(Object.isFrozen(Object)) + Object.isExtensible(Object);",
  ],
])("%s answers as node", async (_, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), SLOW);

// A known gap: node answers an array of length 3.
it(
  "a call through the value of Array ends at the built-in caller's abort",
  async () => {
    await abortsAtRunTime(
      `${ID}id(Array).call(undefined, 3);`,
      runnerOptions(),
      "call through a value of a built-in the realm cannot call",
    );
  },
  SLOW,
);

it("lists every initial string own name of RegExp.prototype, including the legacy compile", () => {
  expect([...initialObjectStringKeys(REGEXP_PROTOTYPE_ID)!].sort()).toEqual(
    Object.getOwnPropertyNames(RegExp.prototype).sort(),
  );
});

// (#7918) Node 22 has no Temporal, so its list lacks the one ES2026 name `toTemporalInstant`.
it("lists every initial string own name of Date.prototype, including the Annex B names", () => {
  expect([...initialObjectStringKeys(DATE_PROTOTYPE_ID)!].sort()).toEqual(
    [...Object.getOwnPropertyNames(Date.prototype), "toTemporalInstant"].sort(),
  );
});

// A key the global object does not own misses, as in node (an abort until main 2026-12-19).
it(
  "a global object key it does not own misses",
  async () => agreesWithNode(`var out = "" + this.foo + typeof this.foo;`, true, runnerOptions(), freshRealmOut),
  SLOW,
);

it(
  "inherits Object methods across Date.prototype",
  async () => {
    await agreesWithNode(
      `var p = Date.prototype;
var out = String(p.hasOwnProperty === Object.prototype.hasOwnProperty) + ":" + p.hasOwnProperty("getTime") + ":" +
  p.hasOwnProperty("probe") + ":" + p.propertyIsEnumerable("getTime") + ":" + p.isPrototypeOf(new Date(0));`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  },
  SLOW,
);

it(
  "inherits Object methods across RegExp.prototype and observes an inherited replacement",
  async () => {
    await agreesWithNode(
      `var p = RegExp.prototype;
var out = String(p.hasOwnProperty === Object.prototype.hasOwnProperty);
out += ":" + p.hasOwnProperty("multiline") + ":" + p.propertyIsEnumerable("multiline") + ":" + p.isPrototypeOf(/a/);
var key = "hasOwn" + "Property";
Object.prototype.hasOwnProperty = function () { return 7; };
out += ":" + p[key]() + ":" + /a/[key]();`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  },
  SLOW,
);
