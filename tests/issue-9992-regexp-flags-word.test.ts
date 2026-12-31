// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9992 — `flags` of an unchanged RegExp comes from its flags word, without the eight property reads. Checked against
// node: every flag, and each way a program can make one of those reads answer something else.
import { describe, expect, it } from "vitest";
import { BUILTIN_GUARDED_FLAG } from "../src/runtime/wasmgc/values/builtin-function-layouts.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

const getter = (target: string, key: string, body: string) =>
  `Object.defineProperty(${target}, "${key}", { configurable: true, get: function () { ${body} } });`;

const PROGRAMS: readonly (readonly [string, string])[] = [
  [
    "every flag, of literals and made ones",
    `var all = [/a/, /a/g, /a/i, /a/m, /a/s, /a/u, /a/v, /a/y, /a/d, /a/dgimsuy, new RegExp("a", "yg"), RegExp("a", "vi")];
var out = all.map(function (r) { return "<" + r.flags + ">" + r; }).join();`,
  ],
  [
    "an own property over a flag",
    `var r = /a/g, seen = "";
${getter("r", "global", 'seen += "g"; return false;')} ${getter("r", "sticky", 'seen += "y"; return 1;')}
var s = /a/i; Object.defineProperty(s, "hasIndices", { value: "yes" });
var out = r.flags + ":" + seen + ":" + s.flags + ":" + /a/g.flags;`,
  ],
  [
    "any other own property",
    `var r = /a/gi; r.note = 1; r[Symbol("x")] = 2; var out = r.flags; delete r.note; out += r.flags + r.lastIndex;`,
  ],
  [
    "a frozen RegExp and a moved lastIndex",
    `var r = Object.freeze(/a/gm), s = /a/y; s.lastIndex = 5; Object.preventExtensions(s); var out = r.flags + s.flags;`,
  ],
  [
    "a getter of the prototype replaced and put back",
    `var r = /a/g, own = Object.getOwnPropertyDescriptor(RegExp.prototype, "ignoreCase"), out = r.flags + ":";
${getter("RegExp.prototype", "ignoreCase", "return this === r;")}
out += r.flags + ":" + /a/g.flags + ":"; Object.defineProperty(RegExp.prototype, "ignoreCase", own); out += r.flags + /a/i.flags;`,
  ],
  [
    "a getter of the prototype deleted",
    `var r = /a/gy, out = r.flags; delete RegExp.prototype.sticky; out += ":" + r.flags;
Object.prototype.sticky = 1; out += ":" + r.flags + ":" + /b/.flags; delete Object.prototype.sticky; out += ":" + r.flags;`,
  ],
  [
    "another prototype",
    `var r = /a/g, s = /a/m; Object.setPrototypeOf(r, { flags: "none" }); var out = r.flags + ":";
var heir = Object.create(RegExp.prototype, { unicode: { value: true } }); Object.setPrototypeOf(s, heir);
out += s.flags + ":" + /a/m.flags;`,
  ],
  [
    "an instance of a class over RegExp",
    `class Mine extends RegExp { get dotAll() { return true; } } class Plain extends RegExp {}
var out = new Mine("a", "g").flags + ":" + new Plain("a", "gi").flags + ":" + "aba".replace(new Plain("a", "g"), "c");`,
  ],
  [
    // Sorted: V8 reads "unicodeSets" after "sticky", against §22.2.6.4.
    "the getter on other values",
    `var get = Object.getOwnPropertyDescriptor(RegExp.prototype, "flags").get, out = "", order = [];
out += get.call({ global: 1, unicode: "", sticky: {} }) + ":" + get.call(RegExp.prototype) + ":" + get.call(/a/s) + ":";
var watched = {}; ["sticky", "global", "dotAll", "hasIndices", "unicodeSets", "unicode", "multiline", "ignoreCase"].forEach(
  function (key) { Object.defineProperty(watched, key, { get: function () { order.push(key); return key < "m"; } }); });
out += get.call(watched) + ":" + order.sort().join() + ":" + get.call(function () {});
[undefined, null, 1, "s", true].forEach(function (value) { try { get.call(value); out += "no"; } catch (e) { out += e.name; } });`,
  ],
  [
    "a getter that throws, and one that changes the prototype",
    `var r = /a/g, out = ""; ${getter("r", "multiline", 'throw new Error("m");')}
try { r.flags; } catch (e) { out += e.message; } var s = /a/g;
${getter("s", "hasIndices", 'Object.defineProperty(RegExp.prototype, "sticky", { value: true }); return false;')}
out += ":" + s.flags + ":" + /a/.flags;`,
  ],
  [
    "compile gives other flags",
    `var r = /a/g, out = r.flags; r.compile("b", "im"); out += ":" + r.flags + ":" + r.test("B");`,
  ],
  [
    "what reads the flags: match, replace, split, matchAll and a copy",
    `var out = ["a1b2".match(/\\d/g), "a1b2".match(/\\d/).index, "a1b2".replace(/\\d/g, "-"), "a1b2".split(/\\d/i),
  Array.from("a1b2".matchAll(/\\d/g)).length, new RegExp(/x/gi).flags, new RegExp(/x/gi, "s").flags].join("|");`,
  ],
];

describe("#9992 flags of a RegExp", () => {
  it.each(PROGRAMS)("%s", (_, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), 300_000);

  it("asks for the unchanged prototype before the first property read", async () => {
    const result = await compileAfterRpc(`var out = /a/g.flags;`, { ...runnerOptions(), emitWat: true });
    const getter = result.wat.slice(result.wat.indexOf("(func $__realm_regexp_flags"));
    const guard = getter.indexOf(`i32.const ${BUILTIN_GUARDED_FLAG}`);
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(getter.indexOf("call "));
  }, 300_000);
});
