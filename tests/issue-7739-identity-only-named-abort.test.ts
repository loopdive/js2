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
  ["RegExp.prototype's own names", "var n = Object.getOwnPropertyNames(RegExp.prototype);", "%RegExp.prototype%"],
  ["freezing Date.prototype with unmodelled symbol keys", "Object.freeze(Date.prototype);", "%Date.prototype%"],
  [
    "a static the realm leaves out, by a key known at run time",
    'function read(o, k) { return o[k]; } var f = read(Object, "group" + "By");',
    "%Object%",
  ],
  // The test of an integrity level needs every own key, Symbols included, and the attributes of each. (An extensible
  // receiver answers isFrozen and isSealed false before any walk.)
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

// Rows of the table above until the realm modelled them.
it.each([
  [
    "a call through a constructor value",
    `function id(x) { return x; } var out = String(id(Number).call(undefined, 7));`,
  ],
  ["the same for Array", `function id(x) { return x; } var out = String(id(Array).call(undefined, 3).length);`],
  ["(#8812) a write to a static", `Object.keys = function () { return [3]; }; var out = String(Object.keys({}));`],
  [
    "(#9249) Object.seal of the partial realm root",
    `Object.seal(Object.prototype); Object.prototype.valueOf = 1; var out = typeof Object.prototype.valueOf + delete Object.prototype.toString;`,
  ],
  [
    "(#9249) Object.freeze of a partial Array.prototype",
    `Object.freeze(Array.prototype); Array.prototype.map = 1; Array.prototype.own = 1;
var out = typeof Array.prototype.map + typeof Array.prototype.own;`,
  ],
  ["Object.freeze of Object", `Object.freeze(Object); var out = Object.isFrozen(Object) + "," + typeof Object.keys;`],
])("%s answers as in node", async (_, source) => agreesWithNode(source, true, runnerOptions(), freshRealmOut), SLOW);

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
