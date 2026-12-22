// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("gives a RegExp another pattern and flags and answers it", async () => {
  await agrees(`
    var r = /ab/g, out = [];
    r.lastIndex = 1;
    out.push(r.compile("c(d)", "i") === r, r.lastIndex, r.exec("xCD")[1], r.test("ab"), r.global);
    function show() { out.push(r.source + "/" + r.flags); }
    r.compile(); show();
    r.compile(undefined, "g"); show();
    r.compile(/q/gi); show();
    r.compile(r); show();
    r.compile(null, undefined); show();
    var a = [/a/, /b/g];
    for (var i = 0; i < 2; i++) a[i].compile("x" + i, "g");
    out.push("x0x1x0".replace(a[0], "-"), "x0x1x1".split(a[1]).length, "x0x0".match(a[0]).length, "zx1".search(a[1]));
    out = out.join();
  `);
}, 180000);

it("changes one RegExp of a literal, not the next", async () => {
  await agrees(`
    function make() { return /a/g; }
    var one = make(), two = make();
    one.compile("b");
    var out = one.source + two.source + two.flags + make().source;
  `);
}, 180000);

it("leaves the RegExp as it was where a step throws, but for a lastIndex that is read-only", async () => {
  await agrees(`
    var r = /x/g, out = "", log = "";
    function t(f) { try { f(); out += "no"; } catch (e) { out += e.constructor.name; } }
    function text(name, value) { return { toString: function () { log += name; if (!value) throw new RangeError(name); return value; } }; }
    t(function () { r.compile(/a/, "g"); });
    t(function () { r.compile("(", ""); });
    t(function () { r.compile("a", "gg"); });
    t(function () { r.compile(text("p", "a"), text("f")); });
    t(function () { RegExp.prototype.compile.call({}, "a"); });
    t(function () { RegExp.prototype.compile.call(1, "a"); });
    out += r.source + r.flags + log;
    Object.defineProperty(r, "lastIndex", { value: 45, writable: false });
    t(function () { r.compile(/updated/gi); });
    out += r.source + r.flags + r.lastIndex;
  `);
}, 180000);

it("holds compile, exec and test as functions of RegExp.prototype", async () => {
  await agrees(`
    var c = RegExp.prototype.compile, d = Object.getOwnPropertyDescriptor(RegExp.prototype, "compile");
    var exec = RegExp.prototype.exec, test = RegExp.prototype.test;
    var out = [c.name, c.length, d.writable, d.enumerable, d.configurable, exec.call(/b/, "abc").index,
      test.call(/z/, "abc")].join();
  `);
}, 180000);
