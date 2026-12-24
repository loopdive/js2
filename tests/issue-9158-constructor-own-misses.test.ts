// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9158 — a key that a built-in constructor does not own, read, written or tested through a value the program does not
// name: `v.constructor.isBuffer`.
import { describe, expect, it } from "vitest";
import { runInNewContext } from "node:vm";
import { lacksOwnKey, unstoredOwnKeys } from "../src/runtime/contracts/realm-own-misses.js";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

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
      `function add(o) { return "" + o + +o + (o < "g"); } var out = "" + Array + add(Date);`,
    ],
    [
      "a conversion that looks for toJSON",
      `function Box(c) { this.c = c; } var out = JSON.stringify(new Box(Object)) + (Object.toJSON === undefined);`,
    ],
  ])("%s agrees with node", async (_label, source) => agreesWithNode(source), SLOW);

  it(
    "a key the constructor owns and the realm leaves out still ends the program",
    async () => {
      await abortsAtRunTime(
        `function read(o, k) { return typeof o[k]; } var out = read(Object, "group" + "By");`,
        runnerOptions(),
      );
    },
    SLOW,
  );
});

it.each(["Array", "Date", "Map", "Number", "Object", "Promise", "RegExp", "String"])(
  "the keys %s is said to lack or leave out are Node's",
  (name) => {
    const own: string[] = runInNewContext(`Object.getOwnPropertyNames(${name})`);
    const listed = new Set(["length", "name", ...unstoredOwnKeys(`%${name}%`, () => false)!]);
    expect(own.filter((key) => !listed.has(key))).toEqual([]);
    expect(own.filter((key) => lacksOwnKey(`%${name}%`, key))).toEqual([]);
  },
);
