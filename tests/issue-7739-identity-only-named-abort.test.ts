// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7739 — what the realm does not model of a catalog row it holds only as an identity (`identityOnly`: the
// constructors and the global object; (#7916) not %RegExp.prototype% or %Date.prototype%, which are complete) or
// holds fixed (`fixed`: `Object`'s statics) is unknown, so the kernel aborts: an own-key miss, its own keys, its
// [[Prototype]] link, a write to a fixed row. The abort fires in a function named for that row
// (`…:builtins:unmodelled:<catalog id>`), so a trap's innermost frame names it.
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { NATIVE_REALM_CATALOG, REGEXP_PROTOTYPE_ID } from "../src/runtime/contracts/native-realm-catalog.js";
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
  // (#7807) A write to the row is never proven: it stays fixed (#7826).
  [
    "a new key defined on RegExp.prototype",
    'Object.defineProperty(RegExp.prototype, "probe", { configurable: true, value: 1 });',
    "%RegExp.prototype%",
  ],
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
  ["an unmodelled global object key", "var g = this.foo;", "%GlobalObject%"],
  [
    "a call through an identity-only constructor value",
    "function id(x) { return x; } id(Number).call(undefined, 7);",
    "%Number%",
  ],
  ["the same for Array", "function id(x) { return x; } id(Array).call(undefined, 3);", "%Array%"],
  ["ToString of a constructor", "var s = String(Number);", "%Number%"],
  ["ToString of Array", "var s = String(Array);", "%Array%"],
  ["a write to a fixed static", "Object.keys = function () { return []; };", "%Object%"],
])(
  "%s ends at the named abort of its row",
  async (_, source, row) =>
    // A fresh realm for node: a row may write a built-in, which must not reach this worker.
    expect(await abortsAtRunTime(source, preparedOptions(), undefined, (body) => runInNewContext(body, {}))).toMatch(
      new RegExp(`:builtins:unmodelled:${row}$`),
    ),
  SLOW,
);

// (#7916) RegExp.prototype and Date.prototype are complete rows: a member without an algorithm is still a value.
it.each([
  ["the unmodelled RegExp.prototype toString", "var f = RegExp.prototype.toString;"],
  ["an unmodelled RegExp.prototype key", "var f = /a/.compile;"],
  ["an unmodelled Date.prototype key", "var f = new Date(0).toISOString;"],
])("%s agrees with node", (_, source) => agreesWithNode(`${source}\nvar out = [typeof f, f.length].join();`), SLOW);

it("lists every initial string own name of RegExp.prototype, including the legacy compile", () => {
  const row = NATIVE_REALM_CATALOG.intrinsics.find((intrinsic) => intrinsic.id === REGEXP_PROTOTYPE_ID)!;
  const names = row.properties.flatMap(({ key }) => (key.kind === "string" ? [key.value] : []));
  expect(names.sort()).toEqual(Object.getOwnPropertyNames(RegExp.prototype).sort());
});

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
