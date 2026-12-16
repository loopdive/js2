// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7694: Array.prototype.indexOf on the Prepared standalone path, beside String.prototype.indexOf's rung.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("finds the first strictly equal element from fromIndex, beside a string's indexOf", () =>
  agrees(`
    function S() { this.lexical = ["a", "b"]; this.name = "cab"; }
    var s = new S();
    var out = String(s.lexical.indexOf("b")) + String(s.name.indexOf("b")) + String(s.lexical.indexOf("z"));
    var o = {};
    o.a = [1, "b", 3, "b"];
    var a = o.a;
    out += ":" + String(a.indexOf()) + ":" + String(a.indexOf("1"));
  `));

it("starts at fromIndex: positive, from the end and past either end", () =>
  agrees(`
    var o = {};
    o.a = [1, "b", 3, "b"];
    var a = o.a;
    var out = String(a.indexOf("b", 2)) + ":" + String(a.indexOf("b", -1)) + ":" + String(a.indexOf("b", -100))
      + ":" + String(a.indexOf("b", 9));
  `));

it("converts fromIndex: infinite, NaN, fractional and a string", () =>
  agrees(`
    var o = {};
    o.a = [1, "b", 3, "b"];
    var a = o.a;
    var out = String(a.indexOf("b", Infinity)) + ":" + String(a.indexOf("b", -Infinity))
      + ":" + String(a.indexOf("b", NaN)) + ":" + String(a.indexOf(3, 1.7)) + ":" + String(a.indexOf("b", "1"));
  `));

it("skips holes and compares NaN and signed zeros strictly", () =>
  agrees(`
    var o = {};
    o.a = [1, , NaN, 0, undefined];
    var a = o.a;
    var out = String(a.indexOf(undefined)) + ":" + String(a.indexOf(NaN)) + ":" + String(a.indexOf(-0))
      + ":" + String([].indexOf(1)) + ":" + String([-0].indexOf(0)) + ":" + String(1 / [0].indexOf(0))
      + ":" + String(1 / [0].indexOf(0, -0)) + ":" + String(1 / [0].indexOf(0, -0.5));
  `));

it("finds elements in a program that creates no function value", () =>
  agrees(`
    var s = {};
    s.lexical = ["a", "b"];
    s.name = "cab";
    var out = String(s.lexical.indexOf("b")) + String(s.name.indexOf("b")) + String(s.lexical.indexOf("z"));
  `));

it("borrows indexOf on array-likes and converts fromIndex only for a non-empty receiver", () =>
  agrees(`
    var indexOf = Array.prototype.indexOf;
    var log = "";
    var r = { 0: "a", 1: "b", length: 2 };
    var proto = { 1: "p" };
    var inherited = Object.create(proto);
    inherited.length = 3;
    var out = String(indexOf.call(r, "b")) + ":" + String(inherited.indexOf === undefined)
      + ":" + String(indexOf.call(inherited, "p"))
      + ":" + String(indexOf.call({ length: 0 }, 1, { valueOf: function () { log += "V"; return 0; } }))
      + ":" + String(indexOf.call(r, "a", { valueOf: function () { log += "W"; return 0; } }))
      + ":" + log + ":" + String(indexOf.call(5, 1));
    try { indexOf.call(undefined, 1); } catch (e) { out += ":" + String(e instanceof TypeError); }
    var f = [].indexOf;
    out += ":" + String(f.call(["x", "y"], "y")) + String(String.prototype.indexOf.call("xyz", "z"));
  `));

it("aborts indexOf on a String: the realm lacks its index properties", () =>
  abortsAtRunTime(
    `var out = Array.prototype.indexOf.call("abc", "b");`,
    runnerOptions(),
    "Array.prototype.indexOf on a String: the realm lacks its index properties",
  ));
