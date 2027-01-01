// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9158 — a key that a built-in constructor does not own, read, written or tested through a value the program does not
// name: `v.constructor.isBuffer`.
import { describe, expect, it } from "vitest";
import { runInNewContext } from "node:vm";
import { NATIVE_REALM_CATALOG } from "../src/runtime/contracts/native-realm-catalog.js";
import { lacksOwnKey, unstoredOwnKeys } from "../src/runtime/contracts/realm-own-misses.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;

describe("#9158 a key no built-in constructor has, by a value of it", () => {
  it.each([
    [
      "flat's test for a Buffer, on values of every kind",
      `var root = Object.prototype; function isBuffer(o) { return o && o.constructor && typeof o.constructor.isBuffer === "function" && o.constructor.isBuffer(o); }
       var out = [{ a: 1 }, [1], new Date(0), "s", 1, true, null, undefined, new Map(), new Set(), /x/, new Error("e")].map(isBuffer).join();`,
    ],
    [
      "a key put together at run time",
      `function read(o, k) { return typeof o[k + "Buffer"] + (k + "Buffer" in o); } var out = [Object, Array, Date, Number, Promise].map(function (c) { return read(c, "is"); }).join();`,
    ],
    [
      "a write, a later read and a delete",
      `function put(o, k) { o[k] = 3; var r = o[k]; delete o[k]; return r + "," + o[k]; } var out = put(Array, "zz") + put(Object, "zz");`,
    ],
    [
      "an inherited and a deleted own key",
      `function read(o, k) { return typeof o[k]; } var of = Array.of; delete Array.of; var out = read(Array, "of") + read(Array, "toStringX") + read(Array, 0); Array.of = of;`,
    ],
    [
      "a conversion to a string, which reads valueOf first",
      `function f(o) { return typeof ("" + o) + +o + (o == 1); } var out = f(Array) + f(Date);`,
    ],
    [
      "a conversion that looks for toJSON",
      `function Box(c) { this.c = c; } var out = JSON.stringify(new Box(Object)) + (Object.toJSON === undefined);`,
    ],
  ])("%s agrees with node", async (_label, source) => agreesWithNode(source), SLOW);

  it(
    "distinguishes an own static from the same key on a different constructor",
    async () => {
      await agreesWithNode(
        `function read(o, k) { return typeof o[k]; }
       var key = "group" + "By", out = read(Object, key) + "/" + read(Array, key);`,
        true,
        runnerOptions(),
      );
    },
    SLOW,
  );
});

it("every constructor whose keys are all listed owns no other in node", () => {
  const listed = NATIVE_REALM_CATALOG.intrinsics.filter(
    ({ id, callable, identityOnly }) => callable && identityOnly && unstoredOwnKeys(id) && id !== "%TypedArray%",
  );
  expect(listed.length).toBeGreaterThan(15);
  for (const { id } of listed) {
    const own: string[] = runInNewContext(`Object.getOwnPropertyNames(${id.replaceAll("%", "")})`);
    const known = new Set(["length", "name", ...unstoredOwnKeys(id)!]);
    expect(
      own.filter((key) => !known.has(key) || lacksOwnKey(id, key)),
      id,
    ).toEqual([]);
  }
});
