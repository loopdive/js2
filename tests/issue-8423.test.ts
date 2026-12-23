// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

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
}, 600000);

it("changes one RegExp of a literal, not the next", async () => {
  await agrees(`
    function make() { return /a/g; }
    var one = make(), two = make();
    one.compile("b");
    var out = one.source + two.source + two.flags + make().source;
  `);
}, 600000);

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
}, 600000);

it("holds compile, exec and test as functions of RegExp.prototype", async () => {
  await agrees(`
    var c = RegExp.prototype.compile, d = Object.getOwnPropertyDescriptor(RegExp.prototype, "compile");
    var exec = RegExp.prototype.exec, test = RegExp.prototype.test;
    var out = [c.name, c.length, d.writable, d.enumerable, d.configurable, exec.call(/b/, "abc").index,
      test.call(/z/, "abc")].join();
  `);
}, 600000);

it("reads the pattern of a RegExp before it converts the flags of its copy", async () => {
  await agrees(`
    var r = /a/g, flags = { toString: function () { r.compile("z", "y"); return "i"; } };
    var made = new RegExp(r, flags), out = [made.source, made.flags, r.source, r.flags];
    r = /b/;
    var called = RegExp(r, flags);
    out.push(called.source, called.flags, called.test("xB"), "zBb".replace(called, "-"));
    r = /c/;
    try { new RegExp(r, { toString: function () { r.compile("d"); return "gg"; } }); } catch (e) { out.push(e.name, r.source); }
    out = out.join();
  `);
}, 600000);

it("checks a RegExp before split converts an object limit, whose code may undo a write", async () => {
  await abortsAtRunTime(
    `var r = /a/;
     Object.defineProperty(r, "flags", { value: "i", configurable: true });
     var out = "xAx".split(r, { valueOf: function () { delete r.flags; return 9; } }).length;`,
    runnerOptions(),
    "String.prototype.split on a RegExp with an own property besides lastIndex",
    freshRealmOut,
  );
  await agrees(`
    var limit = { valueOf: function () { return 2; } };
    var out = "" + "a,b,c".split(/,/, limit).length + "a,b,c".split(",", limit).length + "a,b,c".split({}, limit).length;
  `);
}, 600000);

it("never uses a matcher that a conversion between its choice and its use replaced", async () => {
  const aborts = (method: string, body: string) =>
    abortsAtRunTime(
      body,
      runnerOptions(),
      `${method} converting an object in a program that calls RegExp.prototype.compile`,
      freshRealmOut,
    );
  await aborts(
    "String.prototype.split",
    `var r = /,/, out = "a,b;c;d".split(r, { valueOf: function () { r.compile(";"); return 9; } }).length;`,
  );
  await agrees(
    `var r = /,/, k = Symbol.split, out = "" + r[k]("a,b;c;d", { valueOf: function () { r.compile(";"); return 9; } }).length;`,
  );
  await aborts(
    "String.prototype.replace",
    `var r = /a/;
     r.lastIndex = { valueOf: function () { r.compile("a", "g"); return 0; } };
     var out = "aaa".replace(r, "b");`,
  );
  await agrees(`
    var r = /,/, subject = { toString: function () { r.compile(";"); return "a,b;c;d"; } };
    var out = [String.prototype.split.call(subject, r, 2).length];
    r = /a/;
    out.push("aab".replace(r, { toString: function () { r.compile("b", "g"); return "x"; } }));
    r = /a/;
    r.lastIndex = { valueOf: function () { r.compile("(b)", "g"); return 0; } };
    var m = "aab".match(r);
    out = out.concat([m.length, m.index, r.lastIndex]).join();
  `);
}, 600000);

it("lists compile behind the accessors among the prototype's own keys", async () => {
  await agrees(`
    var keys = Reflect.ownKeys(RegExp.prototype);
    var out = "" + keys.length + (keys.indexOf("compile") > keys.indexOf("source"));
  `);
}, 600000);
