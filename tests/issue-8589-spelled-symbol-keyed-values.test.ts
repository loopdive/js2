// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8589 (size fix) — Function.prototype[@@hasInstance] and Array.prototype[@@unscopables] are held only where the source
// reads their key by name (`Symbol.hasInstance`, `Symbol.unscopables`, a `with` statement's @@unscopables): an access
// that may find such a value names it. Elsewhere the realm holds neither, so a program that names Symbol pays nothing
// for them, and their owners are unheld for the key: a read of it by a key known only at run time is the named abort.
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;
const HAS_INSTANCE = "%Function.prototype[@@hasInstance]%";
const UNSCOPABLES = "%Array.prototype[@@unscopables]%";

/** Whether the realm of `source` holds each of `ids` (its WAT declares the value's global). */
async function holds(source: string, ids: readonly string[]): Promise<boolean[]> {
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true } as Test262CompileOptions);
  expect(result.success).toBe(true);
  return ids.map((id) => result.wat!.includes(`(global $native-realm:builtins:${id} `));
}

describe("#8589 @@hasInstance and @@unscopables held only where the source reads the key", () => {
  it.each([
    ["Symbol.iterator", `var k = Symbol.iterator; var a = [1, 2]; var t = 0; for (var x of a) t += x;`],
    ["a Symbol and instanceof", `function F() {} var s = Symbol("q"); var r = new F() instanceof F;`],
    ["a computed read off Symbol", `var k = "iterator"; var s = Symbol[k]; function f() {} var r = [][s];`],
    [
      "a property query by a computed key",
      `var s = Symbol("q"); function f(o, k) { return Object.getOwnPropertyDescriptor(o, k); } f([], s); f(f, "x");`,
    ],
    // The key is read, but no owner is held: no array, no function value.
    [
      "a with statement where no array is held",
      `var s = Symbol("q"); var o = { x: 1 }; var out = ""; with (o) { out += x; }`,
    ],
  ])(
    "%s: neither value",
    async (_label, source) => expect(await holds(source, [HAS_INSTANCE, UNSCOPABLES])).toEqual([false, false]),
    SLOW,
  );

  it(
    "an access by a key the source reads holds its value alone; a with statement reads @@unscopables",
    async () => {
      const hasInstance = `var k = Symbol.hasInstance; function F() {} var h = F[k];`;
      expect(await holds(hasInstance, [HAS_INSTANCE, UNSCOPABLES])).toEqual([true, false]);
      const unscopables = `var k = Symbol.unscopables; var u = [][k];`;
      expect(await holds(unscopables, [HAS_INSTANCE, UNSCOPABLES])).toEqual([false, true]);
      expect(await holds(`var s = Symbol("q"); var a = [1]; with (a) { length; }`, [UNSCOPABLES])).toEqual([true]);
    },
    SLOW,
  );

  it.each([
    ["Function.prototype", `var k = "hasInstance"; function F() {} var r = F[Symbol[k]];`, "%Function.prototype%"],
    ["Array.prototype", `var k = "unscopables"; var r = [][Symbol[k]];`, "%Array.prototype%"],
  ])(
    "elsewhere %s is unheld for the key: a read by a key known only at run time aborts",
    async (_label, source, owner) => {
      await abortsAtRunTime(
        source,
        runnerOptions(),
        `the realm does not hold ${owner}[a Symbol key known only at run time]`,
      );
    },
    SLOW,
  );

  // (#8361) The program scan takes a string literal's member of Symbol as it takes a dotted one.
  it.each([
    [
      `Symbol["hasInstance"]`,
      `function F() {} var h = Function.prototype[Symbol["hasInstance"]]; var out = [h.call(F, new F()), h.call(F, {})].join();`,
    ],
    [
      `Symbol["iterator"]`,
      `var i = [1, 2][Symbol["iterator"]](); var out = [i.next().value, i.next().value, i.next().done].join();`,
    ],
    [
      `Symbol["unscopables"]`,
      `var u = Array.prototype[Symbol["unscopables"]]; var out = [typeof u, u.values, u.concat].join();`,
    ],
  ])(
    "%s, spelled by a string literal, holds what the dotted key holds",
    (_label, source) => agreesWithNode(source, true, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "a read of the key in a function the selector refuses still holds the value another access finds",
    () =>
      agreesWithNode(
        `function refused() { with ({}) { function g() {} } return Symbol.unscopables; }
var k = "unscopables";
var out = typeof [][Symbol[k]];`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "instanceof without the key: OrdinaryHasInstance, a computed @@hasInstance called, with over an array",
    () =>
      agreesWithNode(
        `var out = "";
function F() {} var o = new F();
out += (o instanceof F) + "" + ({} instanceof F) + (F instanceof Function) + (o instanceof F.bind()) + ",";
var C = {};
C[Symbol["has" + "Instance"]] = function (v) { return v === 1; };
out += (1 instanceof C) + "" + (2 instanceof C) + ",";
var a = [1, 2];
with (a) { out += length; }`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );
});
