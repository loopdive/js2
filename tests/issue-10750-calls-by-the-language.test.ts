// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10750: code that the language calls by itself runs accessors, and the analysis knows what they change. */
import { describe, it } from "vitest";
import { check } from "./helpers/sealed-programs.js";

const BOX = `
function Box(n) { this.size = n; this.twice = n + n; }
Box.prototype.sum = function () { return this.size + this.twice; };
var box = new Box(1), other = new Box(2);
var item = { get area() { box.size = "big"; return 1; } }, named = { get area() { box.size = "big"; return 1; }, toString() { return "t"; } };
function put() { this.area = "s"; return true; }
var changing = { set area(v) { box.size = v; } };`;

describe("#10750 what the language runs by itself", { timeout: 60_000 }, () => {
  it.each([
    ["a getter in what `toJSON` gives", "", "JSON.stringify({ toJSON() { return [item]; } })"],
    ["one of an object with a `toString`", "", "JSON.stringify({ toJSON() { return { list: [named] }; } })"],
    [
      "one in what a `toJSON` gives that the program does not spell",
      "var key = ['to', 'JSON'].join(''); Array[key] = function () { return [item]; };",
      "JSON.stringify(Array)",
    ],
    [
      "a setter that an unknown `Symbol.hasInstance` runs",
      "changing[Symbol.hasInstance] = new WeakRef(put).deref();",
      "({}) instanceof changing",
    ],
    ["one that an unknown `toString` runs", "changing.toString = new WeakRef(put).deref();", "`${changing}`"],
    [
      "one that an iterator runs",
      "changing[Symbol.iterator] = function* () { yield put.call(this); };",
      "[...changing]",
    ],
  ])("changes a field of a struct: %s", (_, before, code) =>
    check(`${BOX} ${before} function test() { var given = String(${code}); return given + box.sum() + other.sum(); }`, [
      "Box",
    ]),
  );
});
